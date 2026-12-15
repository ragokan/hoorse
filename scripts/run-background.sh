#!/bin/sh

# macOS passes the clamp to descendants. A package script inside a CI step already has it.
if [ "${HOORSE_NORMAL_PRIORITY:-}" != 1 ] &&
   [ "${HOORSE_WORKLOAD_PRIORITY:-}" != utility ] &&
   [ -x /usr/sbin/taskpolicy ]; then
  export HOORSE_WORKLOAD_PRIORITY=utility
  exec /usr/sbin/taskpolicy -c utility "$@"
fi

exec "$@"
