// The Machine feature (features.md §13): the `machine` route. The integrator calls
// `registerMachineFeature()` once at startup.
import { registerScreen } from "../../app";
import { MachineScreen } from "./screen";

/** Registers the Machine screen; returns a function that removes it. */
export function registerMachineFeature(): () => void {
  return registerScreen("machine", () => <MachineScreen />);
}