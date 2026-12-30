"""Offline bridge from trusted planning intake to a task-bound asset request.

Cross-app identities are NOT assumed equal. Bindings must be established by an
independent authenticated pairing flow before construction. No network or models.
"""
from dataclasses import dataclass
from .command_inbox import Source
from .asset_quarantine import AssetError


@dataclass(frozen=True)
class AssetSourceBinding:
    command_source: Source
    attachment_source: Source


class TaskAssetRequests:
    def __init__(self, intake, quarantine, *, bindings):
        self.intake, self.quarantine = intake, quarantine
        self.bindings = frozenset(bindings)
        if not self.bindings or any(type(b) is not AssetSourceBinding or
                type(b.command_source) is not Source or type(b.attachment_source) is not Source
                for b in self.bindings):
            raise AssetError('explicit verified cross-app bindings required')

    def register(self, command_id, *, request_id, attachment_source,
                 media_type, max_bytes, expires, enabled=False):
        if enabled is not True: raise AssetError('task attachment registration disabled')
        task = self.intake.get(command_id)
        if task.state not in ('awaiting_planning','planning_claimed'):
            raise AssetError('task is not available for attachment requests')
        if AssetSourceBinding(task.intent.source,attachment_source) not in self.bindings:
            raise AssetError('unverified cross-app task owner binding')
        # Task identity comes exclusively from durable intake, never a filename,
        # attachment body, user-supplied task string or model-created identifier.
        self.quarantine.request(request_id,task_id=task.task_id,source=attachment_source,
                                media_type=media_type,max_bytes=max_bytes,expires=expires)
        return task.task_id
