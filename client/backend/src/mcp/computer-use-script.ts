import variant from '@jitl/quickjs-singlefile-mjs-release-sync';
import { newQuickJSWASMModuleFromVariant, type QuickJSContext, type QuickJSDeferredPromise } from 'quickjs-emscripten-core';

// Only data crosses this boundary. No Node objects, module loader, filesystem or network.
const bootstrap = `
const cua = ((send) => {
  const call = async (...args) => {
    const { json, bytes } = await send(JSON.stringify(args))
    if (bytes && !json) return new Uint8Array(bytes)
    const value = json ? JSON.parse(json) : undefined
    if (bytes) value.screenshot = new Uint8Array(bytes)
    return value
  }
  return {
    computer: { target: 'mac' },
    listApps: (options) => call('listApps', null, options),
    getState: (options) => call('getState', null, options),
    async getApp(name, options) {
      const id = await call('getApp', null, name, options)
      const methods = ['getAXState','getScreenshot','getAXStateAndScreenshot','pressKey','click',
        'scroll','paste','typeText','confirmEdit','selectText','setValue','performSecondaryAction','drag',
        'focus','dismiss','selectOption','setChecked']
      return Object.fromEntries(methods.map(method => [method, (...args) => call(method, id, ...args)]))
    }
  }
})(globalThis.send)
delete globalThis.send
`;

type Dispatch = (request: unknown) => Promise<{ value?: unknown; bytes?: ArrayBuffer } | void>;

// One interpreter per active Computer Use turn. Pump promises here so an unawaited
// operation cannot outlive a block and a failed operation always ends the batch.
export class ComputerUseScript {
  private vm?: QuickJSContext;
  private pending?: { result: QuickJSDeferredPromise; request: string };
  private parallel = false;
  private deadline = 0;

  constructor(private readonly signal: AbortSignal) {}

  private async create() {
    const module = await newQuickJSWASMModuleFromVariant(variant);
    this.signal.throwIfAborted();
    const vm = this.vm = module.newContext();
    vm.runtime.setMemoryLimit(32 * 1024 * 1024);
    vm.runtime.setMaxStackSize(512 * 1024);
    vm.runtime.setInterruptHandler(() => this.signal.aborted || performance.now() > this.deadline);
    const send = vm.newFunction('send', arg => {
      if (this.pending || !arg || vm.typeof(arg) !== 'string') {
        this.parallel = true;
        return vm.undefined;
      }
      const result = vm.newPromise();
      this.pending = { result, request: vm.getString(arg) };
      return result.handle;
    });
    vm.setProp(vm.global, 'send', send);
    send.dispose();
    this.deadline = performance.now() + 250;
    vm.unwrapResult(vm.evalCode(bootstrap)).dispose();
    return vm;
  }

  async run(code: string, dispatch: Dispatch) {
    const vm = this.vm ?? await this.create();
    this.deadline = performance.now() + 250;
    // JS_EVAL_FLAG_ASYNC enables top-level await with persistent lexical bindings.
    const block = vm.unwrapResult(vm.evalCode(code, 'computer-use.js', 128));
    try {
      for (let count = 0; count <= 128; count++) {
        this.signal.throwIfAborted();
        vm.unwrapResult(vm.runtime.executePendingJobs(128));
        const state = vm.getPromiseState(block);
        if (state.type === 'rejected') {
          try { throw new Error(vm.getString(state.error)); } finally { state.error.dispose(); }
        }
        if (state.type === 'fulfilled') {
          state.value.dispose();
          if (!this.pending && !this.parallel && !vm.runtime.hasPendingJob()) return;
        }
        if (this.parallel || !this.pending || state.type !== 'pending' || vm.runtime.hasPendingJob()) {
          throw new Error('Await each Computer Use operation in order.');
        }
        if (count === 128) throw new Error('Computer Use block exceeded 128 operations.');
        const { result, request } = this.pending;
        if (request.length > 128_000) throw new Error('Computer Use argument too large.');
        const reply = await dispatch(JSON.parse(request));
        this.signal.throwIfAborted();
        this.deadline = performance.now() + 250;
        const response = vm.newObject();
        try {
          if (reply?.value !== undefined) vm.newString(JSON.stringify(reply.value)).consume(h => vm.setProp(response, 'json', h));
          if (reply?.bytes) vm.newArrayBuffer(reply.bytes).consume(h => vm.setProp(response, 'bytes', h));
          result.resolve(response);
          this.pending = undefined;
        } finally { response.dispose(); }
      }
    } finally { block.dispose(); }
  }

  discardPending() {
    // Drop the host callbacks without settling the promise. Rejecting it would
    // let the failed block resume inside a guest catch/finally on the next run.
    this.pending?.result.dispose();
    this.pending = undefined;
  }

  dispose() {
    this.discardPending();
    this.vm?.dispose();
    this.vm = undefined;
    this.parallel = false;
  }
}
