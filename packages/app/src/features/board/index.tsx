// The Board feature (docs/board.md): the `board` route's screen. The integrator calls `registerBoardFeature()` once at
// startup, after Machine; Trustme builds leave it out.
import { registerScreen } from "../../app";
import { BoardScreen } from "./screen";

/** Registers the Board screen; returns a function that removes it. */
export function registerBoardFeature(): () => void {
  return registerScreen("board", (props) => <BoardScreen route={props.route} />);
}