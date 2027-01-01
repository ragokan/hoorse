// Per-host Trustme devices: this person's devices (`trustme.devices.list`) and revoking one. One retained read,
// refreshed after a revoke and when the connection comes back.
import type { HostStore } from "../../core";
import { ExtResource, HostResources, perHost } from "../../core/ext";
import { listDevices, revokeDevice } from "./rpc";
import type { DeviceView } from "@hoorse/protocol/trustme/views";

export class TrustmeDevicesStore {
  private readonly resource: ExtResource<DeviceView[]>;
  private readonly binding: HostResources;

  constructor(readonly host: HostStore) {
    this.resource = new ExtResource<DeviceView[]>("trustme-devices", (signal) => listDevices(host.api, signal));
    this.binding = new HostResources(host, [this.resource]);
  }

  readonly state = () => this.resource.state();
  readonly data = () => this.resource.data();

  retain(): () => void {
    return this.binding.retain();
  }

  refresh(): Promise<void> {
    return this.resource.refresh();
  }

  /** Removes a device: its credential stops working and its connections close (this device's too, when it is the one removed). */
  revoke(id: string): Promise<void> {
    return revokeDevice(this.host.api, id);
  }
}

export const trustmeDevices = perHost((host: HostStore) => new TrustmeDevicesStore(host));
