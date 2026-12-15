// The `errorCode` a `file_explorer_response` carries when a request named a path the daemon can't
// serve because of what the path is, not because the daemon failed. The app asks about paths it
// isn't sure of, such as the target of a chat link, which may be a file, a folder or gone, so the
// daemon answers these without logging them as problems.
//
// `not_a_directory`: a listing of a file.
// `not_found`: a listing or a read of a path that doesn't exist, or sits under a file. A workspace
// whose own folder is gone is not this: it is a daemon problem and stays an error.
export const NOT_A_DIRECTORY_CODE = "not_a_directory";
export const PATH_NOT_FOUND_CODE = "not_found";

export type FileExplorerErrorCode = typeof NOT_A_DIRECTORY_CODE | typeof PATH_NOT_FOUND_CODE;
