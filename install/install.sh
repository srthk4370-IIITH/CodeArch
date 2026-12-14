#!/usr/bin/env sh
# CodeArch installer for macOS and Linux.
# Checks Node.js, installs the "getcodearch" npm package globally, checks PATH,
# and suggests local models. Safe to run again. Asks before installing anything.
# Usage: sh install.sh      (or: curl -fsSL <URL>/install.sh | sh)

PKG="getcodearch"
NEED=22

say()  { printf '%s\n' "$*"; }
ask()  { # ask "question" -> 0 for yes. Works when piped from curl by reading the terminal.
  if [ -r /dev/tty ]; then printf '%s [y/N] ' "$1" >/dev/tty; read -r a </dev/tty; else return 1; fi
  case "$a" in y|Y|yes|YES) return 0 ;; *) return 1 ;; esac
}
node_major() { command -v node >/dev/null 2>&1 && node -p 'process.versions.node.split(".")[0]' 2>/dev/null; }

say "CodeArch installer"
say ""

major=$(node_major)
if [ -z "$major" ] || [ "$major" -lt "$NEED" ]; then
  if [ -z "$major" ]; then say "Node.js was not found. CodeArch needs Node.js $NEED or newer."
  else say "Node.js $major found. CodeArch needs Node.js $NEED or newer."; fi
  if command -v brew >/dev/null 2>&1; then
    if ask "Install Node.js with Homebrew (brew install node)?"; then brew install node || exit 1; fi
  elif [ -s "$HOME/.nvm/nvm.sh" ]; then
    if ask "Install Node.js $NEED with nvm?"; then . "$HOME/.nvm/nvm.sh" && nvm install $NEED && nvm use $NEED || exit 1; fi
  elif command -v curl >/dev/null 2>&1; then
    say "Option: install nvm (https://github.com/nvm-sh/nvm), a per user Node manager. No sudo needed."
    if ask "Download and run the nvm installer now?"; then
      curl -fsSL https://raw.githubusercontent.com/nvm-sh/nvm/v0.40.1/install.sh | sh || exit 1
      export NVM_DIR="$HOME/.nvm"; . "$NVM_DIR/nvm.sh" && nvm install $NEED && nvm use $NEED || exit 1
    fi
  fi
  major=$(node_major)
  if [ -z "$major" ] || [ "$major" -lt "$NEED" ]; then
    say "Node.js $NEED or newer is still missing. Install it from https://nodejs.org and run this script again."
    exit 1
  fi
fi
say "Node.js $(node -v) is fine."

# Install. A per user prefix avoids sudo when the default global folder is not writable.
prefix=$(npm config get prefix 2>/dev/null)
if [ -w "$prefix/lib" ] || [ -w "$prefix" ]; then
  npm install -g "$PKG" || exit 1
else
  say "The global npm folder ($prefix) needs admin rights."
  say "I will install into your home folder instead: $HOME/.npm-global (no sudo)."
  if ask "Continue?"; then
    npm install -g "$PKG" --prefix "$HOME/.npm-global" || exit 1
    PATH="$HOME/.npm-global/bin:$PATH"; export PATH
    NEWBIN="$HOME/.npm-global/bin"
  else say "Cancelled. Nothing was installed."; exit 1; fi
fi

# PATH check
if ! command -v codearch >/dev/null 2>&1; then
  bin="${NEWBIN:-$(npm config get prefix)/bin}"
  say ""
  say "codearch was installed but its folder is not on your PATH: $bin"
  case "${SHELL:-}" in */zsh) rc="$HOME/.zshrc" ;; */bash) rc="$HOME/.bashrc" ;; *) rc="$HOME/.profile" ;; esac
  if ask "Add it to $rc?"; then
    printf '\nexport PATH="%s:$PATH"\n' "$bin" >> "$rc"
    say "Added. Open a new terminal, then run: codearch"
  else
    say "Add this line to your shell profile yourself:  export PATH=\"$bin:\$PATH\""
  fi
  PATH="$bin:$PATH"; export PATH
fi
command -v codearch >/dev/null 2>&1 && say "Installed: $(command -v codearch)"

# Optional local models
say ""
if command -v ollama >/dev/null 2>&1; then
  say "Ollama found. For local explanations run:"
  say "  ollama pull qwen3:1.7b"
  say "  ollama pull nomic-embed-text"
else
  say "Optional: install Ollama (https://ollama.com) to explain code with a model on your machine, then run:"
  say "  ollama pull qwen3:1.7b"
  say "  ollama pull nomic-embed-text"
  say "Without it, CodeArch still works and can use a cloud key from its settings."
fi
say ""
say "Done. Try:  codearch ."
