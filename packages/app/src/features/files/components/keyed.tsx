// Mounts its content once per key (React's `key` on the source's MountedFilePanel / handle per
// target): a new key unmounts the old content and mounts the new one; nothing else the content reads
// remounts it. A one-row keyed `Each`, whose row is built in its own scope.
import type { JSX } from "nsh";

export function Keyed<K extends string>(props: { value: K; children: (value: K) => JSX.Element }) {
  return (
    <Each of={[props.value]} key={(value: K) => value}>
      {(value: () => K) => props.children(value())}
    </Each>
  );
}