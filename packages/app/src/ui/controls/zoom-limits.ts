// Where a zoomable image's scale stands against its limits (the toolbar's disabled buttons). NSH reports the scale as a
// float, and the last event of an animated zoom to the largest scale on Android can stop a hair short of it (7.9999 for
// 8), so a strict compare left "Zoom in" enabled at the largest zoom: the lightbox zoom test failed on it one run in three.
const SCALE_TOLERANCE = 0.001;

/** The scale is at the largest, or within a hair of it. */
export const atMaxZoom = (scale: number, max: number): boolean => scale >= max - SCALE_TOLERANCE;

/** The scale is at the fit (1), or within a hair of it. */
export const atFitZoom = (scale: number): boolean => scale <= 1 + SCALE_TOLERANCE;
