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


def load_routes(path):
    """Load explicitly declared event-to-profile mappings; never infer a route."""
    import json
    from pathlib import Path
    def unique_pairs(pairs):
        obj={}
        for key,value in pairs:
            if key in obj: raise RoutingError("duplicate configuration key")
            obj[key]=value
        return obj
    try:
        raw=json.loads(Path(path).read_text(encoding="utf-8"),object_pairs_hook=unique_pairs)
    except (OSError,UnicodeError,json.JSONDecodeError) as exc:
        raise RoutingError("cannot read valid route configuration") from exc
    if not isinstance(raw,dict) or set(raw)!={"routes"} or not isinstance(raw["routes"],list):
        raise RoutingError("configuration must contain only a routes array")
    routes=[]
    for item in raw["routes"]:
        if not isinstance(item,dict) or set(item)!={"event_type","role","profile"}:
            raise RoutingError("route requires only event_type, role and profile")
        routes.append(Route(**item))
    result=Router(routes)
    for event in {r.event_type for r in routes}: result.resolve(event)
    return result
