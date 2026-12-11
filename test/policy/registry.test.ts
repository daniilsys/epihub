import { expect, test } from 'vitest';
import { registry } from '../../src/policy/registry.ts';

test('classifies the tools of the epiplan Apple Calendar add-on (branch addon/apple-calendar)', () => {
  for (const name of ['apple_calendar_status', 'list_apple_calendars', 'combined_schedule', 'check_availability']) {
    expect(registry[`planning/${name}`]).toBe('read');
  }
  for (const name of [
    'connect_apple_calendar',
    'sync_calendar_event',
    'sync_all',
    'update_calendar_event',
    'remove_calendar_event',
    'create_external_event',
  ]) {
    expect(registry[`planning/${name}`]).toBe('write');
  }
});
