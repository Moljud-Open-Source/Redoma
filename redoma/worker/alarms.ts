// deps.alarms: one pending ring per (group, key). This file holds what is the
// same everywhere: names, keys and the handle the app gets. What keeps an
// alarm and rings it is the platform: a Durable Object alarm on Cloudflare
// (cloudflare.ts), a table and a timer on Linux (../native/alarms.ts).
import type { Alarm } from "../../deps/alarms.ts";
import type { Platform } from "./platform.ts";

/** What a pending alarm is: enough to ring it. */
export interface Pending {
  name: string;
  key: string;
  time: number;
}

export type AlarmHandler = (key: string, time: Date) => void | Promise<void>;

/** Where the alarms of a test app live: in memory, rung only by `app.runAlarms`. */
export type TestAlarms = Map<string, Pending>;

const NAME = /^[A-Za-z0-9_-]{1,50}$/;

export function checkAlarmName(name: unknown): asserts name is string {
  if (typeof name !== "string" || !NAME.test(name)) {
    throw new TypeError(`alarms.handle: ${JSON.stringify(name)} is not a valid name. Use letters, digits, "-" and "_", at most 50, for example "reminder".`);
  }
}

/** The handle `deps.alarms.handle` returns. `tests` is set for a test app, whose alarms never reach the platform. */
export function alarmHandle(platform: Platform, name: string, tests: TestAlarms | undefined): Alarm {
  const id = (method: string, key: string): string => {
    if (typeof key !== "string" || key === "" || key.length > 200) {
      throw new TypeError(`alarms "${name}": ${method} needs a key that is a non-empty string of at most 200 characters (got ${JSON.stringify(key)}).`);
    }
    return JSON.stringify([name, key]);
  };
  return {
    async set(key: string, time: Date | number): Promise<void> {
      const at = time instanceof Date ? time.getTime() : time;
      if (typeof at !== "number" || !Number.isFinite(at)) {
        throw new TypeError(`alarms "${name}": set needs a Date or a time in milliseconds, for example Date.now() + 60_000 (got ${JSON.stringify(time)}).`);
      }
      const target = id("set", key);
      if (tests) tests.set(target, { name, key, time: Math.floor(at) });
      else await platform.alarm(target).set(name, key, Math.floor(at));
    },
    async get(key: string): Promise<Date | null> {
      const target = id("get", key);
      const at = tests ? (tests.get(target)?.time ?? null) : await platform.alarm(target).pending();
      return at === null ? null : new Date(at);
    },
    async cancel(key: string): Promise<void> {
      const target = id("cancel", key);
      if (tests) tests.delete(target);
      else await platform.alarm(target).cancel();
    },
  };
}
