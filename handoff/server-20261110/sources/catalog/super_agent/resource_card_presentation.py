"""Concise owner-facing presentation. Evidence remains in protected ledgers."""
def concise_resource_text(*, can_do, advantages):
    values=[]
    for value in (can_do,advantages):
        if not isinstance(value,str) or not value.strip() or len(value.strip())>100:
            raise ValueError('two concise, source-grounded fields required (max 100 chars each)')
        if any(c in value for c in ('\n','\r','\x00')):
            raise ValueError('one sentence per field required')
        values.append(value.strip())
    return '能干什么：'+values[0]+'\n优点：'+values[1]
