import { computed, inject, type Ref } from 'vue';
import { translate } from '../i18n';
import type { AppMenuItem } from '../shared/menu/app-menu';
import {
  IconClockHour1, IconClockHour2, IconClockHour3, IconClockHour4, IconClockHour5, IconClockHour6,
  IconClockHour7, ClockHour8Icon, IconClockHour9, IconClockHour10, IconClockHour11, IconClockHour12,
  InfinityIcon, LockIcon, LockOpenIcon, SunriseIcon,
} from '../shared/icons/app-icons';
import { computerUseLockKey, formatClock, holdExpiries, isHoldActive } from './computer-use-lock';

// A clock face for each hour, starting at 12, so the one-hour choice shows the hour it will end.
const hourIcons = [IconClockHour12, IconClockHour1, IconClockHour2, IconClockHour3, IconClockHour4, IconClockHour5,
  IconClockHour6, IconClockHour7, ClockHour8Icon, IconClockHour9, IconClockHour10, IconClockHour11];

export function useSettingsMenuLock(nowMs: Ref<number>) {
  const lock = inject(computerUseLockKey, undefined);
  const item = computed<AppMenuItem | undefined>(() => {
    const state = lock?.state.value;
    if (!state?.visible) return undefined;
    if (isHoldActive(state.hold, nowMs.value)) {
      return { id: 'lock-restore', type: 'action', icon: LockOpenIcon, label: translate('surface.computerUseLock.turnOn') };
    }
    const { hour, morning } = holdExpiries(new Date(nowMs.value));
    return {
      id: 'lock', type: 'submenu', icon: LockIcon, label: translate('surface.computerUseLock.enable'),
      items: [
        { id: 'lock-hour', type: 'action', icon: hourIcons[new Date(hour).getHours() % 12], label: translate('surface.computerUseLock.forOneHour') },
        { id: 'lock-morning', type: 'action', icon: SunriseIcon, label: translate('surface.computerUseLock.untilClock', { time: formatClock(morning) }) },
        { id: 'lock-manual', type: 'action', icon: InfinityIcon, label: translate('surface.computerUseLock.untilTurnedOff') },
      ],
    };
  });

  function select(id: string): void {
    if (!lock?.state.value.visible) return;
    const { hour, morning } = holdExpiries(new Date());
    if (id === 'lock-hour') void lock.setHold({ until: hour });
    else if (id === 'lock-morning') void lock.setHold({ until: morning });
    else if (id === 'lock-manual') void lock.setHold({ until: null });
    else if (id === 'lock-restore') void lock.setHold(false);
  }

  return { item, select };
}
