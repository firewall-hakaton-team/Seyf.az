#!/bin/sh
# Builds SeyfBadges.dll (x64) with zig 0.14.1 (https://ziglang.org/download/, any OS):
#   sh apps/windows/SeyfBadges/build.sh [path/to/zig]
# The DLL is checked in at Seyf.Windows/Assets/Badges/SeyfBadges.dll so the app builds without a C compiler;
# rebuild and commit it after changing seyf_badges.c.
set -eu
here=$(cd "$(dirname "$0")" && pwd)
zig=${1:-zig}
out="$here/../Seyf.Windows/Assets/Badges"
mkdir -p "$out"
"$zig" cc -target x86_64-windows-gnu -shared -O2 -s -Wall -Wextra -Werror \
  -o "$out/SeyfBadges.dll" "$here/seyf_badges.c" "$here/seyf_badges.def" \
  -lole32 -luuid -ladvapi32 -luser32
rm -f "$out"/*.lib "$out"/*.pdb
echo "built $out/SeyfBadges.dll"
