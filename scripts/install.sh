#!/bin/sh
# CodeArch installer for macOS and Linux. No sudo, everything under ~/.local.
#   curl -fsSL <url>/install.sh | sh
#   sh scripts/install.sh ./dist/codearch-mac-arm64.tar.gz     (install from a local build)
set -eu
BASE="${CODEARCH_URL:-https://github.com/OWNER/codearch/releases/latest/download}"
DIR="${CODEARCH_DIR:-$HOME/.local/share/codearch}"
BIN="${CODEARCH_BIN:-$HOME/.local/bin}"
case "$(uname -s)" in Darwin) os=mac ;; Linux) os=linux ;; *) echo "Unsupported system: $(uname -s)"; exit 1 ;; esac
case "$(uname -m)" in arm64|aarch64) arch=arm64 ;; x86_64|amd64) arch=x64 ;; *) echo "Unsupported processor: $(uname -m)"; exit 1 ;; esac
name="codearch-$os-$arch"
tmp="$(mktemp -d)"; trap 'rm -rf "$tmp"' EXIT
if [ "${1:-}" ]; then cp "$1" "$tmp/c.tar.gz"; else echo "Downloading CodeArch..."; curl -fsSL "$BASE/$name.tar.gz" -o "$tmp/c.tar.gz"; fi
tar -xzf "$tmp/c.tar.gz" -C "$tmp"
mkdir -p "$DIR" "$BIN"
rm -rf "$DIR/app" "$DIR/node" "$DIR/codearch" "$DIR/VERSION"
cp -R "$tmp/$name/." "$DIR/"
ln -sf "$DIR/codearch" "$BIN/codearch"
echo "CodeArch $(cat "$DIR/VERSION") installed in $DIR"
case ":$PATH:" in *":$BIN:"*) ;; *) echo "Add $BIN to your PATH, for example: echo 'export PATH=\"$BIN:\$PATH\"' >> ~/.profile" ;; esac
echo "Run: codearch            (home screen)"
echo "     codearch <folder>   (open a repository)"
