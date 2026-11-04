import Foundation

/// Delivers one request at a time from the service's background stdin reader.
public enum ServiceRunLoop {
  public static func performAndWait(_ body: @escaping @MainActor @Sendable () -> Void) {
    precondition(!Thread.isMainThread)
    let completed = DispatchSemaphore(value: 0)
    // A dispatch-main request starves the guardian callbacks needed by its nested
    // run-loop waits. Run-loop delivery leaves the main queue free to drain.
    RunLoop.main.perform {
      MainActor.assumeIsolated { body() }
      completed.signal()
    }
    CFRunLoopWakeUp(CFRunLoopGetMain())
    completed.wait()
  }
}
