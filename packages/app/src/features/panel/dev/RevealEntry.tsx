// The session frame (session/dev/Entry.tsx) with every `reveal` the app asks for recorded in storage, in order:
// headless applies a scroll at once, so the motion a test asks about shows only in what was asked.
import { Storage, View, type RevealOptions, type ViewRef } from "nsh";
import "../../session/dev/Entry";

const REVEALS_KEY = "@hoorse:dev/reveals";
const reveals: (RevealOptions | undefined)[] = [];

// Every ref shares one prototype: this view is made only to reach it, and is never mounted.
<View
  ref={(node: ViewRef) => {
    const prototype = Object.getPrototypeOf(node) as Pick<ViewRef, "reveal">;
    const reveal = prototype.reveal;
    prototype.reveal = function (this: ViewRef, options?: RevealOptions) {
      reveals.push(options);
      void Storage.setItem(REVEALS_KEY, JSON.stringify(reveals));
      reveal.call(this, options);
    };
  }}
/>;
