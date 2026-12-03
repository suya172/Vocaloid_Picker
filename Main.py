"""VocaloidPicker Bot の起動エントリポイント。"""

from __future__ import annotations

import logging
import sys

from vocaloid_picker.bot import VocaloidPickerBot
from vocaloid_picker.config import ConfigError, Settings, configure_logging
from vocaloid_picker.storage import JsonStore


def main() -> None:
    """設定を読み込み、Discord Bot を起動する。"""
    try:
        settings = Settings.from_env()
    except ConfigError as exc:
        print(f"設定エラー: {exc}", file=sys.stderr)
        sys.exit(1)

    configure_logging(settings.log_level)
    logger = logging.getLogger(__name__)
    logger.info(
        "VocaloidPicker を初期化しています (daily_post_time=%s, search_tag=%s, data_dir=%s)",
        settings.daily_post_time.strftime("%H:%M"),
        settings.search_tag,
        settings.data_dir,
    )

    store = JsonStore(settings.data_dir, history_limit=settings.history_limit)
    bot = VocaloidPickerBot(settings, store)
    bot.run(settings.token, log_handler=None)


if __name__ == "__main__":
    main()
