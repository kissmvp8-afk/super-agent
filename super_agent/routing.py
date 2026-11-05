"""Deterministic route selection, without setting model windows or executing agents."""
from dataclasses import dataclass

class RoutingError(ValueError): pass

@dataclass(frozen=True)
class Route:
    event_type: str
    role: str
    profile: str
    def __post_init__(self):
        if not all(isinstance(x,str) and x.strip() for x in (self.event_type,self.role,self.profile)):
            raise RoutingError('event_type, role and profile must be nonempty strings')
        if self.role not in ('developer','reviewer','visual'):
            raise RoutingError('unknown role')

class Router:
    """Profiles are opaque references, supplied by a trusted operator; no fallback."""
    def __init__(self,routes):
        self.routes=tuple(routes)
        if any(not isinstance(r,Route) for r in self.routes):raise RoutingError('invalid route')
    def resolve(self,event_type):
        candidates=[r for r in self.routes if r.event_type==event_type]
        if len(candidates)!=1:raise RoutingError('route missing or ambiguous; no dispatch')
        return candidates[0]
