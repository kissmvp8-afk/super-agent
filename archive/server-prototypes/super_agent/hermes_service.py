"""Restricted dedicated-process launcher. No secret is exported or logged."""
import argparse
import json
import os
from pathlib import Path
import stat
import sys

from .command_inbox import CommandError, CommandSelectionError
from .command_delivery import DeliveryHeld, check_handoff, deliver_pending, recover_pending
from .lark_ws_runtime import RuntimeConfig, run_from_environment
from .structured_log import NullLog, StructuredLog, error_fields

# The code gate of the hand-off (docs/hermes-delivery-hold.md): deliver-once and recover-delivery hand commands to the planning intake
# only under a RUN authorization AND with this constant True. It is a constant on purpose: no option, environment variable or file
# turns it on, so the deployed service refuses under every control state until a reviewed code change enables it.
HANDOFF_RUN_PROTOCOL = False


def private_text(path):
    """Read an owner-only regular file without following final symlinks."""
    fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW)
    try:
        info = os.fstat(fd)
        if (not stat.S_ISREG(info.st_mode) or info.st_uid != os.geteuid()
                or stat.S_IMODE(info.st_mode) != 0o600 or info.st_size > 65536):
            raise CommandError('private configuration file required')
        with os.fdopen(fd, 'r', encoding='utf-8', closefd=False) as stream:
            return stream.read(65537)
    finally:
        os.close(fd)


def load_config(directory, *, enabled=False):
    if enabled is not True:
        raise CommandError('explicit listener enablement required')
    root = Path(directory)
    if not root.is_absolute() or root.is_symlink():
        raise CommandError('absolute private runtime directory required')
    info = root.stat()
    if info.st_uid != os.geteuid() or stat.S_IMODE(info.st_mode) & 0o022:
        raise CommandError('private runtime directory required')
    from .lark_command_events import _json
    data = _json(private_text(root / 'hermes-runtime-config.json'))
    expected = {'SUPER_AGENT_LARK_WS_ENABLED', 'LARK_APP_ID', 'LARK_TENANT_KEY',
                'LARK_BOT_OPEN_ID', 'LARK_COMMAND_INBOX_PATH', 'LARK_COMMAND_ALLOWED_SOURCES'}
    if set(data) != expected or any(type(v) is not str for v in data.values()):
        raise CommandError('invalid runtime configuration')
    # Never accept a credential accidentally stored in the public configuration.
    if Path(data['LARK_COMMAND_INBOX_PATH']) != root / 'command-inbox.sqlite':
        raise CommandError('inbox must remain inside runtime directory')
    for name in ('command-inbox.sqlite', 'planning-intake.sqlite'):
        path = root / name
        if path.is_symlink():
            raise CommandError('database symlink rejected')
        if path.exists():
            meta = path.stat()
            if not stat.S_ISREG(meta.st_mode) or meta.st_uid != os.geteuid() or stat.S_IMODE(meta.st_mode) & 0o077:
                raise CommandError('private database required')
    data['SUPER_AGENT_LARK_WS_ENABLED'] = '1'
    data['LARK_APP_SECRET'] = private_text(root / 'hermes-app-secret')
    RuntimeConfig.from_environment(data)
    return data


def main(argv=None):
    parser = argparse.ArgumentParser()
    parser.add_argument('mode', choices=('check', 'listen', 'deliver-once', 'recover-delivery'))
    parser.add_argument('--runtime-dir', required=True)
    parser.add_argument('--enable-listener', action='store_true')
    parser.add_argument('--enable-delivery', action='store_true')
    parser.add_argument('--control-dir', default=None,
                        help='the Athena control directory; deliver-once and recover-delivery refuse without a RUN authorization there')
    parser.add_argument('--command-id', action='append', default=None,
                        help='deliver only these stable command IDs; repeatable')
    parser.add_argument('--structured-log', action='store_true',
                        help='also write one JSON object per line to stdout/stderr (docs/structured-logging.md); off by default')
    args = parser.parse_args(argv)
    if args.command_id is not None and args.mode not in ('deliver-once', 'recover-delivery'):
        parser.error('--command-id is only valid with deliver-once or recover-delivery')
    if args.mode == 'recover-delivery' and not args.command_id:
        parser.error('recover-delivery needs at least one explicit --command-id')
    log = StructuredLog('hermes_service') if args.structured_log else NullLog()
    log.emit('service_start', mode=args.mode)
    code = _run(args, log)
    log.emit('service_exit', level='info' if code == 0 else 'warning', exit_code=code,
             code='ok' if code == 0 else ('interrupted' if code == 130 else None))
    return code


def _run(args, log):
    try:
        os.umask(0o077)
        if args.mode in ('deliver-once', 'recover-delivery'):
            # Before any configuration, secret or database is read: HOLD and every control anomaly stop here.
            check_handoff(args.control_dir, run_protocol=HANDOFF_RUN_PROTOCOL, command_ids=args.command_id)
        try:
            data = load_config(args.runtime_dir, enabled=args.enable_listener)
        except Exception as error:
            log.emit('config_invalid', level='error', **error_fields(error))
            raise
        if args.mode == 'listen':
            log.emit('listener_start')
            run_from_environment(data, log=log)
            log.emit('listener_stop', code='ok')
        elif args.mode == 'deliver-once':
            config = RuntimeConfig.from_environment(data)
            result = deliver_pending(config.inbox_path, str(Path(args.runtime_dir) / 'planning-intake.sqlite'),
                                     allowed_sources=config.allowed_sources, enabled=args.enable_delivery,
                                     command_ids=args.command_id, control_dir=args.control_dir,
                                     run_protocol=HANDOFF_RUN_PROTOCOL)
            for command_id, outcome in result:
                log.bind(command_id).emit('delivery_item', outcome=outcome)
            outcomes = [outcome for _, outcome in result]
            log.emit('delivery_done', count=len(result), accepted=outcomes.count('accepted'),
                     not_retried=outcomes.count('not_retried'))
            print('delivery_completed=' + str(len(result)))
        elif args.mode == 'recover-delivery':
            config = RuntimeConfig.from_environment(data)
            result = recover_pending(config.inbox_path, str(Path(args.runtime_dir) / 'planning-intake.sqlite'),
                                     allowed_sources=config.allowed_sources, enabled=args.enable_delivery,
                                     command_ids=args.command_id, control_dir=args.control_dir,
                                     run_protocol=HANDOFF_RUN_PROTOCOL)
            outcomes = [outcome for _, outcome in result]
            for command_id, outcome in result:
                log.bind(command_id).emit('recovery_item', outcome=outcome)
            log.emit('recovery_done', accepted=outcomes.count('accepted'), conflict=outcomes.count('conflict'),
                     retry_later=outcomes.count('retry_later'))
            print('recovery_accepted=%d recovery_conflict=%d recovery_retry_later=%d' % (
                outcomes.count('accepted'), outcomes.count('conflict'), outcomes.count('retry_later')))
            return 0 if outcomes.count('accepted') == len(outcomes) else 1
        else:
            log.emit('config_valid')
            print('configuration_valid; no_connection_started')
        return 0
    except KeyboardInterrupt:
        return 130
    except DeliveryHeld as exc:
        log.emit('delivery_held', level='warning', code='disabled', state=exc.reason, requested=len(args.command_id or ()))
        print('Hand-off held (' + exc.reason + '); nothing was claimed or delivered.', file=sys.stderr)
        return 1
    except CommandSelectionError as exc:
        log.emit('service_error', level='error', requested=len(args.command_id or ()), **error_fields(exc))
        print('Command selection rejected: ' + str(exc), file=sys.stderr)
        return 1
    except Exception as exc:
        log.emit('service_error', level='error', **error_fields(exc))
        print('Hermes operation unavailable; check protected configuration and explicit enablement.', file=sys.stderr)
        return 1


if __name__ == '__main__':
    raise SystemExit(main())
