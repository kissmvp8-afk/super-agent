"""Opt-in standalone Lark command listener. Never call from a shared SDK process.

Environment is read only on explicit invocation. No credentials are persisted.
Default invocation is disabled, before importing SDK or inspecting credentials.
"""
from dataclasses import dataclass, field
import logging
import os
from pathlib import Path
import sys

from .command_inbox import CommandError, Source
from .lark_command_events import _json, _text
from .lark_ws_commands import LarkWSCommandBridge


@dataclass(frozen=True, repr=False)
class RuntimeConfig:
    app_id: str
    app_secret: str = field(repr=False)
    tenant_key: str
    bot_open_id: str
    inbox_path: str
    allowed_sources: tuple

    @classmethod
    def from_environment(cls, environ):
        if environ.get('SUPER_AGENT_LARK_WS_ENABLED') != '1':
            raise CommandError('Lark command listener disabled')
        try:
            app = _text(environ.get('LARK_APP_ID'), 'app')
            secret = _text(environ.get('LARK_APP_SECRET'), 'secret', 1024)
            tenant = _text(environ.get('LARK_TENANT_KEY'), 'tenant')
            bot = _text(environ.get('LARK_BOT_OPEN_ID'), 'bot')
            path = _text(environ.get('LARK_COMMAND_INBOX_PATH'), 'inbox path', 4096)
            if not Path(path).is_absolute() or not Path(path).parent.is_dir():
                raise ValueError()
            raw = _text(environ.get('LARK_COMMAND_ALLOWED_SOURCES'), 'allowlist', 65536)
            # Reuse strict JSON decoding, including duplicate-field rejection.
            data = _json(raw)
            if set(data) != {'sources'} or type(data['sources']) is not list or not 1 <= len(data['sources']) <= 100:
                raise ValueError()
            sources = []
            for item in data['sources']:
                if type(item) is not dict or set(item) != {'chat_id', 'user_open_id'}:
                    raise ValueError()
                chat = _text(item['chat_id'], 'chat')
                actor = _text(item['user_open_id'], 'user')
                if '*' in chat or '*' in actor or actor == bot:
                    raise ValueError()
                sources.append(Source(tenant, app, chat, actor))
            return cls(app, secret, tenant, bot, path, tuple(sources))
        except Exception:
            raise CommandError('invalid Lark command runtime configuration') from None


class _SuppressSDKLogs(logging.Filter):
    def filter(self, record):
        # SDK error text may include connection URLs or payloads. Do not forward.
        return False


def run_from_environment(environ=None, *, log=None):
    """Explicit blocking start. Caller must authorize credentials and connection.

    No server code invokes this automatically. Dedicated process only: the SDK
    logger is suppressed during the lifetime of the connection. Do not run other
    SDK clients in this process. Configuration errors never echo environment.
    """
    config = RuntimeConfig.from_environment(os.environ if environ is None else environ)
    bridge = LarkWSCommandBridge(config.inbox_path, app_id=config.app_id,
                                tenant_key=config.tenant_key, bot_open_id=config.bot_open_id,
                                allowed_sources=config.allowed_sources, log=log)
    handler = bridge.build_handler()  # Verifies pinned SDK before client creation.
    import lark_oapi as lark
    from lark_oapi.core.log import logger
    quiet = _SuppressSDKLogs()
    previous_level = logger.level
    logger.addFilter(quiet)
    try:
        client = lark.ws.Client(config.app_id, config.app_secret,
                                event_handler=handler, domain=lark.LARK_DOMAIN,
                                log_level=lark.LogLevel.ERROR, auto_reconnect=True)
        client.start()
    except Exception as error:
        if log is not None:
            from .structured_log import error_fields
            log.emit('listener_failed', level='error', **error_fields(error))
        raise CommandError('Lark command listener failed') from None
    finally:
        logger.removeFilter(quiet)
        logger.setLevel(previous_level)


def main():
    try:
        run_from_environment()
    except KeyboardInterrupt:
        return 130
    except Exception:
        print('Lark command listener unavailable; check enablement and configuration.', file=sys.stderr)
        return 1
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
