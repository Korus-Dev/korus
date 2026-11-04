import { flushPromises, mount, type VueWrapper } from '@vue/test-utils';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AppApi } from '@workspace/core/contracts';
import type { LockedComputerUseStatus } from '@workspace/core/locked-computer-use';
import { ElSelect, ElOption, ElButton } from 'element-plus';
import { configureAppClient } from '../../platform-api';
import LockedComputerUseSettings from '../LockedComputerUseSettings.vue';

async function selectAvailability(wrapper: VueWrapper, label: string) {
  await wrapper.get('.el-select').trigger('click');
  await flushPromises();
  const option = [...document.querySelectorAll<HTMLElement>('[role="option"]')].find(el => el.textContent?.trim() === label);
  expect(option).toBeDefined();
  option!.click();
  await flushPromises();
}

describe('Computer Use availability settings', () => {
  let wrapper: VueWrapper;
  afterEach(() => { wrapper?.unmount(); configureAppClient(); document.body.innerHTML = ''; });
  function setup(overrides: Partial<LockedComputerUseStatus> = {}, keepUnlocked = false) {
    let status: LockedComputerUseStatus = { supported: true, installed: false, enabled: false, accessibilityTrusted: true, screenLocked: false, ...overrides };
    const control = vi.fn(async (action: string) => {
      if (action === 'enable') status = { ...status, enabled: true, installed: true };
      if (action === 'disable') status = { ...status, enabled: false };
      if (action === 'remove') status = { ...status, enabled: false, installed: false };
      return status;
    });
    const saveKeepUnlocked = vi.fn(async (_value: boolean) => undefined);
    configureAppClient({ platform: 'desktop', api: { lockedComputerUse: control } as unknown as AppApi });
    wrapper = mount(LockedComputerUseSettings, { props: { keepUnlocked, saveKeepUnlocked }, attachTo: document.body, global: { components: { 'el-select': ElSelect, 'el-option': ElOption, 'el-button': ElButton } } });
    return { control, saveKeepUnlocked };
  }
  it('keeps off and prevent-lock available without native support or installation', async () => {
    const { control, saveKeepUnlocked } = setup({ supported: false, accessibilityTrusted: false });
    await flushPromises();
    await selectAvailability(wrapper, 'Prevent automatic locking');
    expect(saveKeepUnlocked).toHaveBeenLastCalledWith(true);
    expect(wrapper.text()).toContain('even when idle');
    await selectAvailability(wrapper, 'Off');
    expect(saveKeepUnlocked).toHaveBeenLastCalledWith(false);
    expect(control.mock.calls).toEqual([['status']]);
  });
  it('switches from prevent-lock to authorized use only after setup succeeds, and can remove the component', async () => {
    const { control, saveKeepUnlocked } = setup({}, true);
    await flushPromises();
    await selectAvailability(wrapper, 'Allow use while locked');
    expect(control).toHaveBeenLastCalledWith('enable');
    expect(saveKeepUnlocked).toHaveBeenLastCalledWith(false);
    expect(wrapper.get('.el-select').text()).toContain('Allow use while locked');
    await wrapper.get('[aria-label="Remove locked Computer Use component"]').trigger('click');
    await flushPromises();
    expect(control).toHaveBeenLastCalledWith('remove');
    expect(wrapper.get('.el-select').text()).toContain('Off');
  });
  it.each(['cancel', 'error'])('preserves prevent-lock when setup ends with %s', async (failure) => {
    const { control, saveKeepUnlocked } = setup({}, true);
    await flushPromises();
    if (failure === 'error') control.mockRejectedValueOnce(new Error('Administrator approval was cancelled.'));
    else control.mockResolvedValueOnce({ supported: true, installed: false, enabled: false, accessibilityTrusted: true, screenLocked: false });
    await selectAvailability(wrapper, 'Allow use while locked');
    expect(saveKeepUnlocked).not.toHaveBeenCalled();
    expect(wrapper.get('.el-select').text()).toContain('Prevent automatic locking');
    if (failure === 'error') expect(wrapper.text()).toContain('Administrator approval was cancelled.');
  });
  it('can turn off authorized use after Accessibility permission is revoked', async () => {
    const { control, saveKeepUnlocked } = setup({ enabled: true, installed: true, accessibilityTrusted: false });
    await flushPromises();
    await selectAvailability(wrapper, 'Off');
    expect(control).toHaveBeenLastCalledWith('disable');
    expect(saveKeepUnlocked).toHaveBeenLastCalledWith(false);
    expect(wrapper.get('.el-select').text()).toContain('Off');
  });
  it('starts permission setup on choosing locked use, without changing the existing mode', async () => {
    const { control, saveKeepUnlocked } = setup({ accessibilityTrusted: false }, true);
    await flushPromises();
    await selectAvailability(wrapper, 'Allow use while locked');
    expect(control).toHaveBeenLastCalledWith('permission');
    expect(saveKeepUnlocked).not.toHaveBeenCalled();
    expect(wrapper.text()).toContain('Accessibility');
    expect(wrapper.get('.el-select').text()).toContain('Prevent automatic locking');
  });
  it('rolls back authorization when saving the exclusive mode fails', async () => {
    const { control, saveKeepUnlocked } = setup({}, true);
    await flushPromises();
    saveKeepUnlocked.mockRejectedValueOnce(new Error('Settings could not be saved.'));
    await selectAvailability(wrapper, 'Allow use while locked');
    expect(control).toHaveBeenLastCalledWith('disable');
    expect(wrapper.get('.el-select').text()).toContain('Prevent automatic locking');
    expect(wrapper.text()).toContain('Settings could not be saved.');
  });
});
