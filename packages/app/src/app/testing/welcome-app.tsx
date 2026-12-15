// The app with no hosts at all: startup lands on Welcome. For the shell's tests.
import { mount } from "nsh";
import { coreFromStores } from "../../core";
import { HoorseApp } from "../root";

mount(() => <HoorseApp core={coreFromStores({ stores: [], fixture: true })} />);