"""SQLite statement text as tokens, for comparing schema definitions exactly (never by squeezing out white space).

Used to recognize a known table definition (the resource catalog migration, the resource intake ledger). Lexical rules follow
SQLite's tokenizer closely enough for DDL:
  * white space, `-- line comments` and `/* block comments */` separate tokens and are dropped, so a comment can neither add a
    constraint nor hide one, and `TEXTNOTNULL` (one word) stays different from `TEXT NOT NULL` (three);
  * bare words (keywords and identifiers) compare case-insensitively;
  * a string literal '...' (with '' inside) is ONE token whose text is kept exactly, so `CHECK` inside a string is not a CHECK;
  * a quoted identifier "..." / `...` / [...] is one identifier token, kept distinct from a bare word of the same spelling;
  * numbers and punctuation are single tokens.
Anything the tokenizer cannot read (an unterminated string, quote or comment, or an unexpected character) raises SQLTokenError,
which callers treat as "not the known definition".
"""
import re


class SQLTokenError(ValueError):
    pass


_SPACE = re.compile(r'\s+')
_WORD = re.compile(r'[A-Za-z_][A-Za-z0-9_$]*')
_NUMBER = re.compile(r'(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?')
_PUNCT = '(),;.=<>!+-*/%|&~'


def tokens(sql):
    """[(kind, text)] with kind in word/ident/string/number/punct; words are lower-cased. SQLTokenError if unreadable."""
    if type(sql) is not str:
        raise SQLTokenError('statement text required')
    result, at, end = [], 0, len(sql)
    while at < end:
        char = sql[at]
        if char.isspace():
            at = _SPACE.match(sql, at).end()
        elif sql.startswith('--', at):
            newline = sql.find('\n', at)
            at = end if newline < 0 else newline + 1
        elif sql.startswith('/*', at):
            close = sql.find('*/', at + 2)
            if close < 0:
                raise SQLTokenError('unterminated comment')
            at = close + 2
        elif char == "'":
            text, at = _quoted(sql, at, "'")
            result.append(('string', text))
        elif char in '"`':
            text, at = _quoted(sql, at, char)
            result.append(('ident', text))
        elif char == '[':
            close = sql.find(']', at + 1)
            if close < 0:
                raise SQLTokenError('unterminated identifier')
            result.append(('ident', sql[at + 1:close]))
            at = close + 1
        elif _WORD.match(sql, at):
            match = _WORD.match(sql, at)
            result.append(('word', match.group().lower()))
            at = match.end()
        elif _NUMBER.match(sql, at):
            match = _NUMBER.match(sql, at)
            result.append(('number', match.group()))
            at = match.end()
        elif char in _PUNCT:
            two = sql[at:at + 2]
            if two in ('<=', '>=', '<>', '!=', '==', '||', '<<', '>>'):
                result.append(('punct', two))
                at += 2
            else:
                result.append(('punct', char))
                at += 1
        else:
            raise SQLTokenError('unexpected character %r' % char)
    return result


def _quoted(sql, at, quote):
    """The text of a quoted token starting at `at` (the doubled quote is the escape), and the position after it."""
    parts, position = [], at + 1
    while True:
        close = sql.find(quote, position)
        if close < 0:
            raise SQLTokenError('unterminated quoted text')
        parts.append(sql[position:close])
        if sql.startswith(quote * 2, close):
            parts.append(quote)
            position = close + 2
        else:
            return ''.join(parts), close + 1


def without_if_not_exists(items):
    """CREATE TABLE/INDEX/TRIGGER IF NOT EXISTS ... -> the same tokens without IF NOT EXISTS (SQLite stores the statement without it
    only when it was written without it, so both spellings are accepted for a definition we create ourselves)."""
    items = list(items)
    for index in range(len(items) - 3):
        if (items[index][0] == 'word' and items[index][1] in ('table', 'index', 'trigger', 'view')
                and items[index + 1:index + 4] == [('word', 'if'), ('word', 'not'), ('word', 'exists')]):
            return items[:index + 1] + items[index + 4:]
    return items


def same_definition(sql, expected):
    """True when two statements are the same token sequence (IF NOT EXISTS aside). Unreadable text is never the same."""
    try:
        return without_if_not_exists(tokens(sql)) == without_if_not_exists(tokens(expected))
    except SQLTokenError:
        return False


def contains(sql, fragment):
    """True when the token sequence of `fragment` occurs in that of `sql` (comments and string contents never match)."""
    try:
        haystack, needle = tokens(sql), tokens(fragment)
    except SQLTokenError:
        return False
    return any(haystack[index:index + len(needle)] == needle for index in range(len(haystack) - len(needle) + 1))
