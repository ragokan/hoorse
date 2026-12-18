// The Packing chat's picture (fixture.ts puts it in the chat), in a module of its own: pictures.test.tsx reads these in the
// test runner, which can't bundle the fixture core.
export const PACKING_SESSION_ID = "ses_fx_chat_packing";
/** show_image's part, its file and its reported size (landscape, 4:3). */
export const PICTURE_PART_ID = "call_fx_show_image";
export const PICTURE_FILE = "image-20261217-101500-a1b2c3.png";
export const PICTURE_CAPTION = "A daisy for the packing list";
export const PICTURE_SIZE = { width: 320, height: 240 };
export const PICTURE_REPLY = "Here is a daisy for the packing list: white petals round a yellow middle.";