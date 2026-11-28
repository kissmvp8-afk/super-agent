"""Read the final marked JSON reply in an AI program's output."""
from dataclasses import dataclass
import json


MAX_OUTPUT = 2 * 1024 * 1024  # characters, including the surrounding transcript


@dataclass(frozen=True)
class MarkedReply:
    error: type[ValueError]
    unavailable: str
    missing: str
    duplicate: str
    invalid: str
    constant: str | None = None

    def read(self, output, start, end):
        if not isinstance(output, str) or len(output) > MAX_OUTPUT:
            raise self.error(self.unavailable)
        at = output.rfind(start)
        stop = output.find(end, at + len(start)) if at >= 0 else -1
        if at < 0 or stop < 0:
            raise self.error(self.missing)
        try:
            return json.loads(output[at + len(start):stop].strip(),
                              object_pairs_hook=self._object, parse_constant=self._constant)
        except self.error:
            raise
        except ValueError:
            raise self.error(self.invalid) from None

    def _object(self, pairs):
        result = dict(pairs)
        if len(result) != len(pairs):
            raise self.error(self.duplicate)
        return result

    def _constant(self, _name):
        raise self.error(self.constant or self.invalid)
