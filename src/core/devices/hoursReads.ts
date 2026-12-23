import type { DeviceView } from "@shared/devices";
import type { WorkHours } from "@shared/workHours";

/** What the reads of this computer's own hours reach (docs/devices.md, "Work hours"). */
type HoursReach = {
  devices: { hours: { of(computerId: string | null): WorkHours | undefined } };
  computers: { list(): DeviceView[] };
};

/** This computer's names, its awake line and its own hours, each only when it has one (`inf:devices:own-name`). */
export function ownNameRead<Names extends object, Awake>(services: {
  devices: {
    hours: HoursReach["devices"]["hours"];
    names: { ownNames(ownComputerName: string): Names };
  };
  ownComputerName: string;
  ownAwakeLine(): Awake | undefined;
}): Names & { awake?: Awake; workHours?: WorkHours } {
  const names = services.devices.names.ownNames(services.ownComputerName);
  const awake = services.ownAwakeLine();
  const workHours = services.devices.hours.of(null);
  return { ...names, ...(awake ? { awake } : {}), ...(workHours ? { workHours } : {}) };
}

/** This computer's own hours beside every other computer's row, as the first mate reads them back (`inf:devices:hours`). */
export function hoursRead(services: HoursReach): { own?: WorkHours; devices: DeviceView[] } {
  const own = services.devices.hours.of(null);
  return { ...(own ? { own } : {}), devices: services.computers.list() };
}
