import { Component, OnInit, computed, inject, signal } from '@angular/core';
import { CommonModule } from '@angular/common';
import { RouterLink } from '@angular/router';
import { FormsModule } from '@angular/forms';
import { HeatingMap, HeatingService } from '../../services/heating.service';
import {
  DeviceItem,
  HomeAssistantEntity,
  SettingsService,
} from '../../services/settings.service';
import { Schedule, SchedulesService } from '../../services/schedules.service';
import { EventDefinition, EventsService } from '../../services/events.service';
import { AlarmMemoryEvent, AlarmRuleData, AlarmService } from '../../services/alarm.service';

export const BLINDS_SCHEDULE_NAME = 'Auto - Blinds';
export const IRRIGATION_SCHEDULE_NAME = 'Auto - Irrigation';

@Component({
  selector: 'app-dashboard',
  standalone: true,
  imports: [CommonModule, RouterLink, FormsModule],
  templateUrl: './dashboard.component.html',
  styleUrl: './dashboard.component.scss'
})
export class DashboardComponent implements OnInit {
  private readonly heatingService = inject(HeatingService);
  private readonly settingsService = inject(SettingsService);
  private readonly schedulesService = inject(SchedulesService);
  private readonly eventsService = inject(EventsService);
  private readonly alarmService = inject(AlarmService);

  // General State
  readonly loading = signal<boolean>(false);
  readonly errorMessage = signal<string | null>(null);
  readonly successMessage = signal<string | null>(null);

  // Heating Section State
  readonly heatingState = signal<'on' | 'off'>('off');
  readonly activeMapName = signal<string>('None');
  readonly activeMap = signal<HeatingMap | null>(null);
  readonly heatingMaps = signal<HeatingMap[]>([]);
  readonly heatingMapsCount = signal<number>(0);
  readonly isOverrideActive = signal<boolean>(false);
  readonly overrideUntil = signal<string | null>(null);
  readonly switchingMap = signal<boolean>(false);
  readonly calendarSlotsCount = signal<number>(0);
  readonly temperatureDevices = signal<DeviceItem[]>([]);

  // Alarm Section State
  readonly alarmEnabled = signal<boolean>(false);
  readonly togglingAlarm = signal<boolean>(false);
  readonly alarmRules = signal<EventDefinition[]>([]);
  readonly alarmEvents = signal<AlarmMemoryEvent[]>([]);
  readonly alarmRulesCount = signal<number>(0);

  // Devices & HA State
  readonly devices = signal<DeviceItem[]>([]);
  readonly hassEntities = signal<HomeAssistantEntity[]>([]);
  readonly operatingDeviceIds = signal<Set<number>>(new Set());
  readonly localDevicePositions = signal<Map<number, number>>(new Map());

  // Schedules & Events State
  readonly schedules = signal<Schedule[]>([]);
  readonly eventDefinitions = signal<EventDefinition[]>([]);

  // Filtered computed signals
  readonly blindDevices = computed(() => {
    return this.devices().filter((d) => d.type === 'blinds');
  });

  readonly irrigationDevices = computed(() => {
    return this.devices().filter((d) => d.type === 'irrigation');
  });

  readonly blindsSchedulesCount = computed(() => {
    return this.schedules().filter(
      (s) => s.name.startsWith(BLINDS_SCHEDULE_NAME) || s.use_case === 'blinds' || s.use_case === 'move_blind'
    ).length;
  });

  readonly blindsEventsCount = computed(() => {
    return this.eventDefinitions().filter(
      (e) => e.use_case === 'blinds' || e.use_case === 'move_blind' || e.name.toLowerCase().includes('blind') || e.name.toLowerCase().includes('persiana')
    ).length;
  });

  readonly irrigationSchedulesCount = computed(() => {
    return this.schedules().filter(
      (s) => s.name.startsWith(IRRIGATION_SCHEDULE_NAME) || s.use_case === 'irrigation' || s.use_case === 'start_irrigation'
    ).length;
  });

  readonly irrigationEventsCount = computed(() => {
    return this.eventDefinitions().filter(
      (e) => e.use_case === 'irrigation' || e.use_case === 'start_irrigation' || e.name.toLowerCase().includes('irrigat')
    ).length;
  });

  readonly scheduledAlarmsToFire = computed(() => {
    return this.schedules().filter((s) => {
      if (s.is_active !== 1 || s.type !== 'one-time') return false;
      const useCase = (s.use_case || '').toLowerCase();
      const name = (s.name || '').toLowerCase();
      return useCase === 'fire_alarm' || name.includes('fire alarm');
    });
  });

  readonly recentAlarmEvents = computed(() => {
    return [...this.alarmEvents()].reverse().slice(0, 4);
  });

  ngOnInit(): void {
    this.loadAllDashboardData();
  }

  loadAllDashboardData(): void {
    this.loading.set(true);
    this.errorMessage.set(null);

    // 1. Load Heating Status
    this.heatingService.getHeatingState().subscribe({
      next: (resp) => {
        this.heatingState.set(resp.state || 'off');
        this.temperatureDevices.set(resp.temperature_devices || []);
        if (resp.active_map) {
          this.activeMap.set(resp.active_map);
          this.activeMapName.set(resp.active_map.name);
        }
        this.isOverrideActive.set(Boolean(resp.is_override_active));
        this.overrideUntil.set(resp.override_until ?? null);
      },
      error: (err) => {
        console.error('Failed to load heating status:', err);
      }
    });

    // 2. Load Heating Maps
    this.heatingService.getHeatingMaps().subscribe({
      next: (resp) => {
        this.heatingMaps.set(resp.maps || []);
        this.heatingMapsCount.set(resp.maps?.length || 0);
        const active = resp.maps?.find((m) => m.id === resp.active_map_id);
        if (active) {
          if (!this.activeMap()) {
            this.activeMap.set(active);
          }
          if (this.activeMapName() === 'None') {
            this.activeMapName.set(active.name);
          }
        }
        if (resp.is_override_active !== undefined) {
          this.isOverrideActive.set(Boolean(resp.is_override_active));
          this.overrideUntil.set(resp.override_until ?? null);
        }
      },
      error: (err) => {
        console.error('Failed to load heating maps:', err);
      }
    });

    // 3. Load Heating Calendar
    this.heatingService.getHeatingCalendar().subscribe({
      next: (resp) => {
        this.calendarSlotsCount.set(resp.calendar?.length || 0);
      },
      error: (err) => {
        console.error('Failed to load heating calendar:', err);
      }
    });

    // 4. Load Configured Devices
    this.settingsService.getDevices().subscribe({
      next: (resp) => {
        this.devices.set(resp.devices || []);
        this.loading.set(false);
      },
      error: (err) => {
        console.error('Failed to load devices:', err);
        this.loading.set(false);
      }
    });

    // 5. Load Home Assistant Entities
    this.settingsService.getHomeAssistantEntities().subscribe({
      next: (resp) => {
        this.hassEntities.set(resp.entities || []);
      },
      error: (err) => {
        console.error('Failed to load HA entities:', err);
      }
    });

    // 6. Load Schedules
    this.schedulesService.getSchedules().subscribe({
      next: (resp) => {
        this.schedules.set(resp.schedules || []);
      },
      error: (err) => {
        console.error('Failed to load schedules:', err);
      }
    });

    // 7. Load Event Definitions
    this.eventsService.getEventDefinitions().subscribe({
      next: (resp) => {
        this.eventDefinitions.set(resp.event_definitions || []);
      },
      error: (err) => {
        console.error('Failed to load events:', err);
      }
    });

    // 8. Load Alarm Configuration
    this.alarmService.getAlarmConfig().subscribe({
      next: (resp) => {
        this.alarmEnabled.set(resp.config?.enabled ?? false);
      },
      error: (err) => {
        console.error('Failed to load alarm config:', err);
      }
    });

    // 9. Load Alarm Memory History
    this.alarmService.getAlarmHistory().subscribe({
      next: (resp) => {
        this.alarmEvents.set(resp.events || []);
      },
      error: (err) => {
        console.error('Failed to load alarm history:', err);
      }
    });

    // 10. Load Alarm Rules
    this.alarmService.getAlarmRules().subscribe({
      next: (resp) => {
        const rules = resp.rules || [];
        this.alarmRules.set(rules);
        this.alarmRulesCount.set(rules.filter((r) => r.is_active === 1).length);
      },
      error: (err) => {
        console.error('Failed to load alarm rules:', err);
      }
    });
  }

  // ==========================================
  // Heating Card Actions & Helpers
  // ==========================================
  toggleHeatingMaster(event: Event): void {
    const inputEl = event.target as HTMLInputElement;
    const targetAction: 'on' | 'off' = inputEl.checked ? 'on' : 'off';

    this.heatingService.setHeatingState({ action: targetAction }).subscribe({
      next: (resp) => {
        this.heatingState.set(resp.state?.state || targetAction);
        this.successMessage.set(`Heating system ${targetAction === 'on' ? 'activated' : 'deactivated'}`);
        setTimeout(() => this.successMessage.set(null), 3500);
      },
      error: (err) => {
        this.errorMessage.set(err.error?.detail || err.message || 'Failed to toggle heating state');
        this.heatingService.getHeatingState().subscribe({
          next: (r) => this.heatingState.set(r.state || 'off'),
          error: () => {}
        });
        setTimeout(() => this.errorMessage.set(null), 5000);
      }
    });
  }

  onSelectHeatingMap(mapIdValue: string | number): void {
    const mapId = Number(mapIdValue);
    if (!mapId || mapId === this.activeMap()?.id) return;

    this.switchingMap.set(true);
    this.heatingService.activateHeatingMap(mapId).subscribe({
      next: (res) => {
        this.switchingMap.set(false);
        if (res.active_map) {
          this.activeMap.set(res.active_map);
          this.activeMapName.set(res.active_map.name);
        }
        this.isOverrideActive.set(Boolean(res.is_override_active));
        this.overrideUntil.set(res.override_until ?? null);
        this.successMessage.set(res.message || `Heating map changed to '${res.active_map?.name}'.`);
        setTimeout(() => this.successMessage.set(null), 3500);
      },
      error: (err) => {
        this.switchingMap.set(false);
        this.errorMessage.set(err.error?.detail || err.message || 'Failed to switch heating map');
        setTimeout(() => this.errorMessage.set(null), 5000);
      }
    });
  }

  clearMapOverride(): void {
    this.switchingMap.set(true);
    this.heatingService.clearHeatingOverride().subscribe({
      next: (res) => {
        this.switchingMap.set(false);
        if (res.active_map) {
          this.activeMap.set(res.active_map);
          this.activeMapName.set(res.active_map.name);
        }
        this.isOverrideActive.set(false);
        this.overrideUntil.set(null);
        this.successMessage.set(res.message || 'Returned to scheduled heating map.');
        setTimeout(() => this.successMessage.set(null), 3500);
      },
      error: (err) => {
        this.switchingMap.set(false);
        this.errorMessage.set(err.error?.detail || err.message || 'Failed to clear override');
        setTimeout(() => this.errorMessage.set(null), 5000);
      }
    });
  }

  formatTemp(temp?: number | string | null): string {
    if (temp === null || temp === undefined || temp === '') return '—';
    const num = typeof temp === 'number' ? temp : parseFloat(String(temp));
    return isNaN(num) ? String(temp) : num.toFixed(1);
  }

  getTargetTemp(deviceId: number): number | null {
    const map = this.activeMap();
    if (!map || !map.rules) return null;
    const val = map.rules[deviceId] ?? map.rules[String(deviceId)];
    if (val !== undefined && val !== null && !isNaN(Number(val))) {
      return Number(val);
    }
    return null;
  }

  // ==========================================
  // Blinds Card Actions & Helpers
  // ==========================================
  isDeviceOperating(deviceId: number): boolean {
    return this.operatingDeviceIds().has(deviceId);
  }

  getDevicePosition(device: DeviceItem): number {
    if (!device) return 100;
    if (this.localDevicePositions().has(device.id)) {
      return this.localDevicePositions().get(device.id)!;
    }
    const match = this.hassEntities().find((e) => e.entity_id === device.entity_id);
    if (match) {
      if (match.current_position !== undefined && match.current_position !== null) {
        return Number(match.current_position);
      }
      if (match.state?.toLowerCase() === 'closed') return 0;
      if (match.state?.toLowerCase() === 'open') return 100;
    }
    return 100;
  }

  getPositionLabel(pos: number): string {
    if (pos === 0) return '0% (Closed)';
    if (pos === 100) return '100% (Open)';
    return `${pos}%`;
  }

  onBlindSliderInput(device: DeviceItem, event: Event): void {
    if (!device) return;
    const inputEl = event.target as HTMLInputElement;
    const val = Math.min(100, Math.max(0, parseInt(inputEl.value, 10) || 0));
    this.localDevicePositions.update((map) => new Map(map).set(device.id, val));
  }

  onBlindSliderChange(device: DeviceItem, event: Event): void {
    if (!device) return;
    const inputEl = event.target as HTMLInputElement;
    const targetPos = Math.min(100, Math.max(0, parseInt(inputEl.value, 10) || 0));

    this.operatingDeviceIds.update((s) => new Set(s).add(device.id));

    this.settingsService.triggerDeviceAction(device.id, 'set_position', targetPos).subscribe({
      next: (resp) => {
        const finalPos = resp.position !== undefined ? resp.position : targetPos;
        this.hassEntities.update((entities) =>
          entities.map((e) =>
            e.entity_id === device.entity_id
              ? {
                  ...e,
                  state: finalPos === 0 ? 'closed' : 'open',
                  current_position: finalPos,
                }
              : e
          )
        );
        this.localDevicePositions.update((map) => {
          const next = new Map(map);
          next.delete(device.id);
          return next;
        });
        this.operatingDeviceIds.update((s) => {
          const next = new Set(s);
          next.delete(device.id);
          return next;
        });
        this.successMessage.set(`Blind '${device.name}' set to ${finalPos}%`);
        setTimeout(() => this.successMessage.set(null), 3500);
      },
      error: (err) => {
        this.localDevicePositions.update((map) => {
          const next = new Map(map);
          next.delete(device.id);
          return next;
        });
        this.operatingDeviceIds.update((s) => {
          const next = new Set(s);
          next.delete(device.id);
          return next;
        });
        this.errorMessage.set(err.error?.detail || err.message || 'Failed to adjust blind position');
        setTimeout(() => this.errorMessage.set(null), 5000);
      }
    });
  }

  // ==========================================
  // Irrigation Card Actions & Helpers
  // ==========================================
  isDeviceOn(device: DeviceItem): boolean {
    if (!device || !device.entity_id) return false;
    const match = this.hassEntities().find((e) => e.entity_id === device.entity_id);
    return match?.state?.toLowerCase() === 'on';
  }

  toggleIrrigationDevice(device: DeviceItem, event: Event): void {
    if (!device) return;
    const inputEl = event.target as HTMLInputElement;
    const targetAction: 'on' | 'off' = inputEl.checked ? 'on' : 'off';

    this.operatingDeviceIds.update((s) => new Set(s).add(device.id));

    this.settingsService.triggerDeviceAction(device.id, targetAction).subscribe({
      next: (resp) => {
        this.hassEntities.update((entities) =>
          entities.map((e) =>
            e.entity_id === device.entity_id ? { ...e, state: resp.state || targetAction } : e
          )
        );
        this.operatingDeviceIds.update((s) => {
          const next = new Set(s);
          next.delete(device.id);
          return next;
        });
        this.successMessage.set(`Irrigation '${device.name}' turned ${targetAction.toUpperCase()}`);
        setTimeout(() => this.successMessage.set(null), 3500);
      },
      error: (err) => {
        this.operatingDeviceIds.update((s) => {
          const next = new Set(s);
          next.delete(device.id);
          return next;
        });
        this.errorMessage.set(err.error?.detail || err.message || 'Failed to toggle irrigation device');
        setTimeout(() => this.errorMessage.set(null), 5000);
      }
    });
  }

  // ==========================================
  // Alarm Card Actions & Helpers
  // ==========================================
  toggleAlarmMaster(event: Event): void {
    const inputEl = event.target as HTMLInputElement;
    const targetEnabled = inputEl.checked;
    this.togglingAlarm.set(true);

    this.alarmService.updateAlarmConfig({ enabled: targetEnabled }).subscribe({
      next: (resp) => {
        this.togglingAlarm.set(false);
        const enabled = resp.config?.enabled ?? targetEnabled;
        this.alarmEnabled.set(enabled);
        this.successMessage.set(`Alarm system ${enabled ? 'armed / activated' : 'disarmed / deactivated'}`);
        if (!enabled) {
          this.schedulesService.getSchedules().subscribe({
            next: (sResp) => this.schedules.set(sResp.schedules || []),
            error: () => {},
          });
        }
        setTimeout(() => this.successMessage.set(null), 3500);
      },
      error: (err) => {
        this.togglingAlarm.set(false);
        inputEl.checked = this.alarmEnabled();
        this.errorMessage.set(err.error?.detail || err.message || 'Failed to toggle alarm state');
        setTimeout(() => this.errorMessage.set(null), 5000);
      }
    });
  }

  getRuleData(rule: EventDefinition): AlarmRuleData {
    return this.alarmService.parseRuleData(rule.data);
  }

  getRuleEventCount(entity: string): number {
    if (!entity) return 0;
    return this.alarmEvents().filter((ev) => ev.entity === entity).length;
  }

  getAlarmDeviceName(entityId: string): string {
    if (!entityId) return 'Unknown Sensor';
    const dev = this.devices().find((d) => d.entity_id === entityId);
    if (dev) return dev.name;
    const hass = this.hassEntities().find((h) => h.entity_id === entityId);
    if (hass) return hass.friendly_name || hass.entity_id;
    return entityId;
  }

  getAlarmDeviceType(entityId: string): string {
    if (!entityId) return 'movement';
    const dev = this.devices().find((d) => d.entity_id === entityId);
    if (dev) return dev.type;
    return 'movement';
  }

  getAlarmDeviceTypeIcon(type: string): string {
    switch (type?.toLowerCase()) {
      case 'door': return '🚪';
      case 'movement': return '🚶';
      case 'presence': return '👤';
      case 'temperature': return '🌡️';
      case 'rain': return '🌧️';
      case 'blinds': return '🪟';
      case 'irrigation': return '💧';
      case 'light': return '💡';
      default: return '📍';
    }
  }
}
