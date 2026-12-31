// Registers Trustme's own Settings pages (Profile, Providers & Google, Archived agents). Hoorse's pages (Appearance,
// Notifications, Saved hosts, About) keep their content; which of them a Trustme build lists is nav.ts's choice.
import { registerSettingsPage } from "../../app";
import { lazySettingsPage } from "./lazy";

const ProfilePage = lazySettingsPage(() => import("./profile").then((module) => module.ProfilePage));
const ProvidersPage = lazySettingsPage(() => import("./providers").then((module) => module.ProvidersPage));
const ArchivedAgentsPage = lazySettingsPage(() => import("./archived").then((module) => module.ArchivedAgentsPage));

export function registerTrustmeSettings(): () => void {
  const removers = [
    registerSettingsPage({
      id: "profile",
      label: "Profile",
      icon: "circle-dot",
      scope: "device",
      keywords: ["name", "picture", "avatar", "photo"],
      render: () => <ProfilePage />,
    }),
    registerSettingsPage({
      id: "providers",
      label: "Providers & Google",
      icon: "plug",
      scope: "device",
      keywords: ["keys", "api key", "gemini", "ai gateway", "gateway", "aigateway", "image", "gmail", "calendar", "google account"],
      render: () => <ProvidersPage />,
    }),
    registerSettingsPage({
      id: "archived",
      label: "Archived helpers",
      icon: "archive",
      scope: "device",
      keywords: ["restore", "archive"],
      render: () => <ArchivedAgentsPage />,
    }),
  ];
  return () => {
    for (const remove of removers.reverse()) remove();
  };
}