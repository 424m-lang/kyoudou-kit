// Cloudflare Workers の入り口。ボードの画面はキットのものをそのまま使う（wrangler.toml の rules で文字列として読み込む）。
// キットの版のファイルも読み込み、各リポジトリに入っている版と比べる（更新をおすすめする版が出ていれば、リーダーに知らせる）
import boardHtml from '../../kit/.kyoudou/board/index.html';
import kitVersion from '../../kit/.kyoudou/version';
import { handle } from './app.js';

export default {
  fetch(request, env) {
    return handle(request, env, { boardHtml, kitVersion });
  },
};
