/** Desktop-local capability; not a daemon or mobile settings contract. */
export type LockedComputerUseAction = 'status' | 'enable' | 'disable' | 'remove' | 'permission';
export type LockedComputerUseStatus = {
  supported: boolean;
  installed: boolean;
  accessibilityTrusted: boolean;
  enabled: boolean;
  screenLocked: boolean;
};
