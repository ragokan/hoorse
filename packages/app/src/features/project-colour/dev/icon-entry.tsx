// Dev entry for ProjectIcon's SVG colour-scheme test: one picked SVG icon with @media prefers-color-scheme rules.
import { mount, setColorScheme, View } from "nsh";
import { Button, ProjectIcon } from "../../../ui";

const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32"><style>rect{fill:#ff0000}@media (prefers-color-scheme: dark){rect{fill:#00ff00}}</style><rect width="32" height="32"/></svg>';
export const SVG_ICON = `data:image/svg+xml,${encodeURIComponent(svg)}`;

mount(() => (
  <View>
    <ProjectIcon initial="S" identityKey='["project","scheme"]' size={32} iconDataUri={SVG_ICON} />
    <Button testID="scheme-light" onPress={() => setColorScheme("light")}>Light</Button>
    <Button testID="scheme-dark" onPress={() => setColorScheme("dark")}>Dark</Button>
  </View>
));
