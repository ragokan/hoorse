#!/bin/sh
# Native baseline, one slot (NATIVE_OUT=<dir>, EXTRA=--release for an optimized host): stream 200 / 2000, session switch, older-page scroll (with --trace), idle visible / hidden.
P=src/features/session/dev/profile.screens.test.tsx
N=src/features/session/dev/profile-native.screens.test.tsx
OUT=${NATIVE_OUT:-artifacts/native}
uptime
sh scripts/native-profile.sh $P "stream a long reply, history 200" PROFILE-STREAM-START PROFILE-STREAM-END 24 $OUT/stream-200
sh scripts/native-profile.sh $P "stream a long reply, history 2000" PROFILE-STREAM-START PROFILE-STREAM-END 24 $OUT/stream-2000
sh scripts/native-profile.sh $P "switch between" PROFILE-SWITCH PROFILE-SWITCH-NEVER 10 $OUT/switch
EXTRA="$EXTRA --trace" sh scripts/native-profile.sh $N "native scroll" NATIVE-SCROLL-START NATIVE-SCROLL-END 6 $OUT/scroll-2000
sh scripts/native-profile.sh $N "native idle visible" NATIVE-IDLE-START NATIVE-IDLE-END 50 $OUT/idle-visible
sh scripts/native-profile.sh $N "native idle hidden" NATIVE-HIDDEN-START NATIVE-HIDDEN-END 50 $OUT/idle-hidden
uptime
echo NATIVE-DONE
