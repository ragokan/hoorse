// Confirm-dialog route scope (confirm-dialog-store.ts `setRoute`/`origin`): a request asked on
// one page answers "no" when the user leaves it, shown or waiting; an app-wide request survives.
//   nsh test src/ui/controls/confirm-dialog.test.ts
import { expect, test } from "nsh/test";
import { navigate, resetNavigation, route } from "../../app/navigation/router";
import { routePath } from "../../app/navigation/routes";
import { confirmDialog, setConfirmDialogRoute } from "./dialog";

const A = { kind: "session", hostId: "local", sessionId: "ses_a" } as const;
const B = { kind: "session", hostId: "local", sessionId: "ses_b" } as const;

const tick = () => new Promise((resolve) => setTimeout(resolve, 10));

test("leaving the page answers no to its requests, shown or waiting, and keeps an app-wide one", async () => {
  resetNavigation(A);
  const shown = confirmDialog({ title: "Shown", message: "On page one" });
  const waiting = confirmDialog({ title: "Waiting", message: "On page one" });
  const appWide = confirmDialog({ title: "Quit", message: "About the app", appWide: true });
  let appWideAnswer: boolean | null = null;
  void appWide.then((value) => {
    appWideAnswer = value;
  });

  navigate(B);
  setConfirmDialogRoute(routePath(route()));
  expect(await shown).toBe(false);
  expect(await waiting).toBe(false);
  await tick();
  expect(appWideAnswer).toBeNull();

  // A request made after the move belongs to the page the user is on.
  const later = confirmDialog({ title: "Later", message: "On page two" });
  let laterAnswer: boolean | null = null;
  void later.then((value) => {
    laterAnswer = value;
  });
  // Reporting the same route again answers nothing.
  setConfirmDialogRoute(routePath(route()));
  await tick();
  expect(laterAnswer).toBeNull();

  navigate(A);
  setConfirmDialogRoute(routePath(route()));
  expect(await later).toBe(false);
  await tick();
  expect(appWideAnswer).toBeNull();
});
