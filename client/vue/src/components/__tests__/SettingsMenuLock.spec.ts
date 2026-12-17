import { mount } from '@vue/test-utils';
import { computed } from 'vue';
import type { ComputerUseLockHold } from '@workspace/core/contracts';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import SettingsMenu from '../SettingsMenu.vue';
import { computerUseLockKey, nextMorning } from '../computer-use-lock';

const clock = (timestamp: number) => new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' }).format(timestamp);

function mountControl(visible: boolean, hold: ComputerUseLockHold = false) {
  const setHold = vi.fn().mockResolvedValue(undefined);
  const wrapper = mount(SettingsMenu, {
    attachTo: document.body,
    global: { provide: { [computerUseLockKey as symbol]: { state: computed(() => ({ visible, hold })), setHold } } },
  });
  return { wrapper, setHold };
}

beforeEach(() => vi.useFakeTimers({ toFake: ['Date'] }));
afterEach(() => { vi.useRealTimers(); document.body.innerHTML = ''; });

describe('K menu screen lock control', () => {
  it('omits the lock action without an on-demand lock provider', async () => {
    for (const wrapper of [mountControl(false).wrapper, mount(SettingsMenu)]) {
      await wrapper.get('button').trigger('click');
      expect(wrapper.get('.settings-menu').text()).not.toMatch(/screen lock/i);
      wrapper.unmount();
    }
  });

  it('offers one hour, the next morning or until turned off, and stores each as a hold', async () => {
    vi.setSystemTime(new Date(2026, 10, 4, 21, 30));
    const { wrapper, setHold } = mountControl(true);
    const trigger = wrapper.get('[aria-label="Settings menu"]');
    const morning = new Date(2026, 10, 5, 9, 0).getTime();
    for (const [label, until] of [
      ['For 1 hour', new Date(2026, 10, 4, 22, 30).getTime()],
      [`Until ${clock(morning)}`, morning],
      ['Until I turn it off', null],
    ] as const) {
      await trigger.trigger('click');
      const menu = wrapper.get('[role="menu"][aria-label="Disable screen lock"]');
      const item = menu.findAll('[role="menuitem"]').find(row => row.text() === label)!;
      if (label === 'For 1 hour') expect(item.get('svg').classes()).toContain('tabler-icon-clock-hour-10');
      await item.trigger('click');
      expect(setHold).toHaveBeenLastCalledWith({ until });
      expect(wrapper.find('.settings-menu').exists()).toBe(false);
    }
    wrapper.unmount();
  });

  it('offers immediate restoration in the menu during a hold', async () => {
    const { wrapper, setHold } = mountControl(true, { until: null });
    await wrapper.get('button').trigger('click');
    await wrapper.findAll('[role="menuitem"]').find(row => row.text().includes('Enable screen lock'))!.trigger('click');
    expect(setHold).toHaveBeenCalledExactlyOnceWith(false);
    wrapper.unmount();
  });

  it('treats an expired hold as inactive', async () => {
    const { wrapper } = mountControl(true, { until: Date.now() - 1000 });
    await wrapper.get('button').trigger('click');
    expect(wrapper.get('.settings-menu').text()).toContain('Disable screen lock');
    wrapper.unmount();
  });
});

describe('next morning', () => {
  it.each([
    [new Date(2026, 10, 4, 21, 30), new Date(2026, 10, 5, 9, 0)],
    [new Date(2026, 10, 4, 8, 30), new Date(2026, 10, 5, 9, 0)],
    [new Date(2026, 10, 4, 2, 0), new Date(2026, 10, 4, 9, 0)],
    [new Date(2026, 11, 31, 23, 59), new Date(2027, 0, 1, 9, 0)],
  ])('from %s is %s', (now, expected) => {
    expect(nextMorning(now)).toBe(expected.getTime());
  });
});
