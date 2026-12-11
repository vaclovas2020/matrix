#!/bin/bash
# Notarizes a signed .app or .pkg with Apple and staples the ticket to it.
#
#   build/darwin/notarize.sh bin/matrix.app
#
# Needs an App Store Connect team API key:
#   NOTARY_KEY_FILE   path to the AuthKey_XXXX.p8 file
#   NOTARY_KEY_ID     key ID
#   NOTARY_ISSUER_ID  issuer ID
set -euo pipefail

target=${1:?usage: notarize.sh FILE}
auth=(
    --key "${NOTARY_KEY_FILE:?is not set}"
    --key-id "${NOTARY_KEY_ID:?is not set}"
    --issuer "${NOTARY_ISSUER_ID:?is not set}"
)

tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT

upload=$target
if [[ -d $target ]]; then # Apple accepts archives, not bare .app folders
    upload="$tmp/$(basename "$target").zip"
    ditto -c -k --keepParent "$target" "$upload"
fi

echo "Notarizing $target (usually takes a few minutes)"
xcrun notarytool submit "$upload" "${auth[@]}" --wait --timeout 30m \
    --output-format plist > "$tmp/result.plist" || { cat "$tmp/result.plist" >&2; exit 1; }
id=$(/usr/libexec/PlistBuddy -c "Print :id" "$tmp/result.plist")
status=$(/usr/libexec/PlistBuddy -c "Print :status" "$tmp/result.plist")
echo "Submission $id: $status"
if [[ $status != Accepted ]]; then
    xcrun notarytool log "$id" "${auth[@]}" >&2 || true
    exit 1
fi

xcrun stapler staple "$target"
xcrun stapler validate "$target"
