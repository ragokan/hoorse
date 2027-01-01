// Runtime appearance. See src/ui/README.md › Appearance.
export { AppearanceProvider } from "./provider";
export {
  appearanceSettings,
  codeFontChoice,
  codeFontOptions,
  codeFontStyle,
  fontSizes,
  monoFont,
  prepareBundledFonts,
  scaleDeviceFontSize as scaleFontSize,
  stepLineHeight,
  uiFont,
  uiFontChoice,
  uiFontOptions,
  updateAppearance,
  workFontSizes,
  workWidth,
} from "./store";
export {
  type AppearanceSettings,
  CHAT_WIDTH_CHOICES,
  chatWidthMax,
  DEFAULT_APPEARANCE_SETTINGS,
  MAX_CODE_FONT_SIZE,
  MAX_CONTENT_FONT_SIZE,
  MAX_UI_BASE_FONT_SIZE,
  MAX_WORK_FONT_SIZE,
  MIN_CODE_FONT_SIZE,
  MIN_CONTENT_FONT_SIZE,
  MIN_UI_BASE_FONT_SIZE,
  MIN_WORK_FONT_SIZE,
  parseChatWidth,
  parseCornerStyle,
  parseWorkWidthPercent,
  type SidebarNavPreference,
  parseClampedFontSize,
} from "./settings";
export { lineHeightOf } from "./theme";
export { THEME_OPTIONS, type ThemePreference } from "../tokens";
