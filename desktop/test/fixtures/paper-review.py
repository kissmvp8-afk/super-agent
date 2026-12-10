# Fake reviewer for floors-e2e: answers the whole-paper mock review (paper-mock-review.js) on the rubric the prompt names,
# with no comments, so the delivered paper is scored but not sent back.
import json, os, re, sys
text = sys.stdin.read()
vid = re.search(r'"venueId":"([^"]+)"', text).group(1)
rubrics = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', '..', 'src', 'data', 'review-rubrics.json')
venue = next(v for v in json.load(open(rubrics, encoding='utf-8'))['venues'] if v['id'] == vid)
def score(d):
    m = re.match(r'^(\d+)-(\d+)$', d['scale'])
    return int(m.group(2)) if m else '良好'
print('<<<PAPER_REVIEW_JSON')
print(json.dumps({'venueId': vid, 'overallScore': venue['overallScale']['values'][0],
                  'dimensions': [{'id': d['id'], 'score': score(d), 'note': '证据链完整，论证清楚'} for d in venue['dimensions']],
                  'comments': [], 'summary': '实测记录支持结论。', 'notViolatingOfficialExclusions': True}, ensure_ascii=False))
print('PAPER_REVIEW_JSON>>>')
