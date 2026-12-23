#!/usr/bin/env bash
# ======================================================================
#  共同作業キットを、リポジトリに導入する。
#  キットの更新にも使える。設定ファイル .kyoudou/config は残す。
#
#  使い方:  bash install.sh <リポジトリのフォルダ>
# ======================================================================
set -u

say()  { printf '%s\n' "$*"; }
warn() { printf '⚠ %s\n' "$*" >&2; }
die()  { printf '✖ %s\n' "$1" >&2; exit 1; }

SELF="${BASH_SOURCE[0]//\\//}"
KIT="$(cd "$(dirname "$SELF")/kit" && pwd)" || die "kit フォルダが見つかりません。"
TARGET="${1:-}"
[ -n "$TARGET" ] || die "使い方: bash install.sh <リポジトリのフォルダ>"
TARGET="${TARGET//\\//}"
[ -d "$TARGET" ] || die "フォルダが見つかりません: $TARGET"
cd "$TARGET" || exit 1
git rev-parse --is-inside-work-tree >/dev/null 2>&1 || die "ここは Git のリポジトリではありません: $TARGET"
cd "$(git rev-parse --show-toplevel)" || exit 1
ROOT="$(pwd)"

# AGENTS.md / CLAUDE.md の「kyoudou:start〜kyoudou:end」の部分だけを差し替える（なければ末尾に足す）
upsert_block() { # $1=書き込み先 $2=差し込む内容
  if [ -f "$1" ] && grep -q '^<!-- kyoudou:start' "$1"; then
    awk -v blk="$2" '
      /^<!-- kyoudou:start/ { while ((getline line < blk) > 0) print line; skip = 1; next }
      /^<!-- kyoudou:end/   { if (skip) { skip = 0; next } }
      !skip { print }' "$1" > "$1.kyoudou-tmp" && mv "$1.kyoudou-tmp" "$1"
  elif [ -f "$1" ]; then
    printf '\n' >> "$1"; cat "$2" >> "$1"
  else
    cp "$2" "$1"
  fi
}

# ファイルの、キットの部分（kyoudou:start〜kyoudou:end）の外の行。リポジトリ独自の内容
own_lines() { # $1=ファイル
  [ -f "$1" ] || return 0
  awk '/^<!-- kyoudou:start/ { skip = 1; next }
       /^<!-- kyoudou:end/   { if (skip) { skip = 0; next } }
       !skip { print }' "$1" | tr -d '\r'
}

# Claude Code に共同作業のルールを読ませる形を、CLAUDE.md の今の中身から決める
#   import:   CLAUDE.md にキットの部分しかない（またはない）→ @AGENTS.md で AGENTS.md ごと読み込む
#   inline:   CLAUDE.md に独自の内容がある → AGENTS.md は読み込まず、共同作業のルールを CLAUDE.md に直接書く。
#             AGENTS.md が CLAUDE.md と同じ内容（ほかの AI 向けの写し）のリポジトリで、読み込むと
#             同じものを 2 回読むことになるため。もともと Claude Code が読んでいなかった AGENTS.md の内容を、
#             キットが読ませ始めることもしない
#   imported: CLAUDE.md の独自の内容が、すでに @AGENTS.md で読み込んでいる → ルールは足さず、補足だけを書く
claude_rules_mode() {
  local own
  own="$(own_lines CLAUDE.md)"
  if printf '%s\n' "$own" | grep -qE '^@(\./)?AGENTS\.md[[:space:]]*$'; then
    printf 'imported'
  elif printf '%s' "$own" | grep -q '[^[:space:]]'; then
    printf 'inline'
  else
    printf 'import'
  fi
}

# CLAUDE.md に差し込む内容を作る（ひな形の「@AGENTS.md」の行を、決めた形に置き換える）
build_claude_block() { # $1=形 $2=書き出し先
  awk -v mode="$1" -v rules="$KIT/templates/agents-block.md" '
    { sub(/\r$/, "") }
    $0 == "@AGENTS.md" {
      if (mode == "import") print
      else if (mode == "inline") {
        print "<!-- この CLAUDE.md にはリポジトリ独自の内容があるので、AGENTS.md 全体は読み込まず、共同作業のルール（AGENTS.md のキットの部分と同じもの）をここに書いています。AGENTS.md のほかの内容も Claude Code に読ませたいときは、この部分より上に「@AGENTS.md」の 1 行を書いて、キットを更新してください -->"
        while ((getline line < rules) > 0) {
          sub(/\r$/, "", line)
          if (line !~ /^<!-- kyoudou:(start|end)/) print line
        }
        close(rules)
      }
      next
    }
    { print }' "$KIT/templates/claude-block.md" > "$2"
}

# ファイルに行がなければ足す
add_lines() { # $1=ファイル 以降=行
  local f="$1" l; shift
  [ -f "$f" ] || : > "$f"
  if [ -s "$f" ] && [ -n "$(tail -c 1 "$f")" ]; then printf '\n' >> "$f"; fi
  for l in "$@"; do grep -qxF -- "$l" "$f" || printf '%s\n' "$l" >> "$f"; done
}

say "共同作業キットを導入します: $ROOT"

# 1. .kyoudou（コマンド・画面・設定）
mkdir -p .kyoudou/bin .kyoudou/lib .kyoudou/board
cp "$KIT/.kyoudou/bin/kyoudou" .kyoudou/bin/kyoudou
cp "$KIT/.kyoudou/lib/"*.jq .kyoudou/lib/
cp "$KIT/.kyoudou/kyoudou.cmd" .kyoudou/kyoudou.cmd
cp "$KIT/.kyoudou/board/index.html" .kyoudou/board/index.html
cp "$KIT/.kyoudou/version" .kyoudou/version
REINSTALL=0
if [ -f .kyoudou/config ]; then
  REINSTALL=1
  say "・設定ファイル .kyoudou/config は、今のものを残しました"
else
  cp "$KIT/.kyoudou/config" .kyoudou/config
fi
chmod +x .kyoudou/bin/kyoudou 2>/dev/null || true
# 前の版の設定ファイルに、新しい項目がなければ足す（今の値は変えない。足すのは、キットの設定ファイルにある既定の値）
for k in $(grep -oE '^[a-z_]+=' "$KIT/.kyoudou/config" | tr -d '='); do
  # project= は team= の新しい名前。前の名前で書いてあれば足さない
  if [ "$k" = project ] && grep -q '^team=' .kyoudou/config; then continue; fi
  if ! grep -q "^$k=" .kyoudou/config; then
    if [ -s .kyoudou/config ] && [ -n "$(tail -c 1 .kyoudou/config)" ]; then printf '\n' >> .kyoudou/config; fi
    grep "^$k=" "$KIT/.kyoudou/config" >> .kyoudou/config
  fi
done

# 1b. 自動マージ（GitHub Actions）。設定の auto_merge が off の間は、動いても何もしない
mkdir -p .github/workflows
cp "$KIT/.github/workflows/kyoudou-auto-merge.yml" .github/workflows/kyoudou-auto-merge.yml

# 2. Claude Code のスキル
mkdir -p .claude/skills
for d in "$KIT/.claude/skills/"*/; do
  n="$(basename "$d")"
  mkdir -p ".claude/skills/$n"
  cp "$d/SKILL.md" ".claude/skills/$n/SKILL.md"
done

# 3. Claude Code の設定（hooks・許可）
SETTINGS_NOTE=""
if [ ! -f .claude/settings.json ]; then
  cp "$KIT/.claude/settings.json" .claude/settings.json
elif grep -q 'kyoudou' .claude/settings.json; then
  # キットの設定の行（許可と hooks）が、すべて入っているか
  missing_kit_lines() {
    grep -oE '"Bash\(bash \.kyoudou/bin/kyoudou [^"]*\)"|kyoudou\\" hook [a-z-]+' "$KIT/.claude/settings.json" | while IFS= read -r l; do
      grep -qF -- "$l" .claude/settings.json || printf '%s\n' "$l"
    done
  }
  if [ -z "$(missing_kit_lines)" ]; then
    say "・.claude/settings.json には、すでにキットの設定が入っています"
  elif ! grep -vE 'kyoudou|^[[:space:]]*[]{}[,]*[[:space:]]*$|"(permissions|allow|hooks|SessionStart|Stop|UserPromptSubmit|PostToolUse|type|command|timeout|matcher)"[[:space:]]*:' \
         .claude/settings.json | grep -q .; then
    # 前の版のキットの設定だけが入っている（手を加えていない）ので、新しい版に置き換える
    mkdir -p .kyoudou/tmp
    cp .claude/settings.json .kyoudou/tmp/settings.json.bak
    cp "$KIT/.claude/settings.json" .claude/settings.json
    say "・.claude/settings.json を新しい版のキットの設定に更新しました（前のものは .kyoudou/tmp/settings.json.bak）"
  else
    cp "$KIT/.claude/settings.json" .claude/settings.kyoudou.json
    SETTINGS_NOTE=".claude/settings.json に、手で足した設定があるため、新しい版のキットの設定は .claude/settings.kyoudou.json に置きました。
  AI に「.claude/settings.kyoudou.json の permissions と hooks を .claude/settings.json に統合して、settings.kyoudou.json を消してください」と頼んでください。"
  fi
else
  cp "$KIT/.claude/settings.json" .claude/settings.kyoudou.json
  SETTINGS_NOTE="既存の .claude/settings.json があるため、キットの設定は .claude/settings.kyoudou.json に置きました。
  AI に「.claude/settings.kyoudou.json の permissions と hooks を .claude/settings.json に統合して、settings.kyoudou.json を消してください」と頼んでください。"
fi

# 4. AI 向けのルール
CLAUDE_MODE="$(claude_rules_mode)"
mkdir -p .kyoudou/tmp
build_claude_block "$CLAUDE_MODE" .kyoudou/tmp/claude-block.md
upsert_block AGENTS.md "$KIT/templates/agents-block.md"
upsert_block CLAUDE.md .kyoudou/tmp/claude-block.md
rm -f .kyoudou/tmp/claude-block.md
case "$CLAUDE_MODE" in
  inline)   say "・CLAUDE.md にリポジトリ独自の内容があるため、AGENTS.md 全体は読み込まず、共同作業のルールを CLAUDE.md に直接書きました" ;;
  imported) say "・CLAUDE.md がすでに AGENTS.md を読み込んでいるため、CLAUDE.md には Claude Code での補足だけを書きました" ;;
esac

# 5. Git の設定ファイル
add_lines .gitignore "# 共同作業キット" ".kyoudou/tmp/" ".kyoudou/board/data.js"
add_lines .gitattributes "# 共同作業キット（改行コードをそろえる）" \
  ".kyoudou/bin/* text eol=lf" ".kyoudou/lib/* text eol=lf" ".kyoudou/config text eol=lf" ".kyoudou/*.cmd text eol=crlf"

# 6. コミットの準備（実行できる印を付けて、コミットの候補に入れる）
git add -- .kyoudou .claude AGENTS.md CLAUDE.md .gitignore .gitattributes .github/workflows/kyoudou-auto-merge.yml 2>/dev/null
git add --chmod=+x -- .kyoudou/bin/kyoudou 2>/dev/null || true

say "✅ キットを導入しました。"
[ -n "$SETTINGS_NOTE" ] && warn "$SETTINGS_NOTE"
say ""
if [ "$REINSTALL" -eq 1 ]; then
  say "次の手順（リーダー。キットの更新）:"
  say "  1. main にいることを確かめる"
  say "  2. bash .kyoudou/bin/kyoudou setup"
  say "     （キットの変更を、ラベル「共同作業キット」のプルリクエストにします。作業カードは作りません）"
  say "  3. 中身を確かめて: bash .kyoudou/bin/kyoudou review --kit 番号 → merge --kit 番号"
  exit 0
fi
say "次の手順（リーダー）:"
say "  1. main にいることを確かめる"
say "  2. bash .kyoudou/bin/kyoudou setup --name \"表示名\""
say "     （ラベルの作成・リーダーの設定・main へのコミットとプッシュを行います）"
say "  3. bash .kyoudou/bin/kyoudou member add <メンバーの GitHub ユーザー名>"
say "  （採用したカードを自動でマージするときは: bash .kyoudou/bin/kyoudou setup --auto-merge adopted）"
