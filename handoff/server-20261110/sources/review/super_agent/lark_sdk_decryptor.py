"""Optional official SDK wrapper; importing this module never imports the SDK.

No auto-installation, network or fallback AES implementation. Version pin is an
API compatibility check, not distribution integrity or provenance verification.
"""
import base64
from importlib import import_module
from importlib.metadata import PackageNotFoundError, version

from .command_inbox import CommandError


SDK_VERSION = '1.7.5'


class SDKUnavailable(CommandError):
    """Missing or incompatible optional runtime dependency."""


class OfficialSDKDecryptor:
    """Callable compatible with LarkHTTPVerifier(decrypt=...).

    Construct explicitly after provisioning an audited lark-oapi==1.7.5 environment.
    The application must independently validate lockfile/hashes/source provenance.
    Never instantiate an SDK client or connection just to decrypt events.
    """
    def __init__(self):
        try:
            installed = version('lark-oapi')
        except PackageNotFoundError:
            raise SDKUnavailable('optional lark-oapi dependency is not installed') from None
        if installed != SDK_VERSION:
            raise SDKUnavailable('optional lark-oapi version must match the audited compatibility pin')
        try:
            self._cipher = import_module('lark_oapi.core.utils').AESCipher
        except Exception:
            raise SDKUnavailable('official SDK AES dependencies are unavailable') from None

    def __call__(self, ciphertext, encrypt_key):
        if type(ciphertext) is not str or type(encrypt_key) is not str or not encrypt_key or len(ciphertext) > 131072:
            raise CommandError('invalid encrypted event input')
        try:
            # Reject ambiguous base64 before handing it to the official SDK.
            raw = base64.b64decode(ciphertext, validate=True)
            if len(raw) < 32 or len(raw) % 16:
                raise ValueError()
            plaintext = self._cipher(encrypt_key).decrypt_str(ciphertext)
            if type(plaintext) is not str or not plaintext or len(plaintext) > 131072:
                raise ValueError()
            plaintext.encode('utf-8', errors='strict')
            return plaintext
        except Exception:
            raise CommandError('official SDK event decryption failed') from None
