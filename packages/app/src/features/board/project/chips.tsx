// Phone status chips: one chip per Status column with its count under the current filter, in the field's order
// (`BoardChips`). "No Status" (option null) is the chip id "", as `expand` spells it.
import type { JSX } from "nsh";
import { BoardChips } from "../chips";
import type { ProjectColumnModel } from "./model";
import { columnSlug, statusColor } from "./model";

export function ProjectChips(props: {
  columns: ProjectColumnModel[];
  selected: string | null;
  onSelect: (option: string | null) => void;
}): JSX.Element {
  const chips = () =>
    props.columns.map((column) => ({
      id: column.column.option ?? "",
      name: column.column.name,
      count: column.count,
      tone: statusColor(column.column.color),
      testID: `project-chip-${columnSlug(column.column.name)}`,
    }));
  return (
    <BoardChips
      chips={chips()}
      selected={props.selected ?? ""}
      onSelect={(id) => props.onSelect(id === "" ? null : id)}
      testID="project-chips"
    />
  );
}