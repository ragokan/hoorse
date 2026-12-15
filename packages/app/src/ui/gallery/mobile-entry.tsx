// The mobile gallery (pages-mobile.tsx) as the whole screen: `scripts/device-test.sh ios|android
// src/ui/gallery/Gallery.mobile.test.tsx`, and headless at a phone's and an iPad's size.
import { mount } from "nsh";
import { AppearanceProvider } from "../appearance";
import { MobileGallery } from "./pages-mobile";

mount(() => (
  <AppearanceProvider>
    <MobileGallery />
  </AppearanceProvider>
));