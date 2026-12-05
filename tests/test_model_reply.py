"""Contract at the planner and work ledger entrances, including their user-facing errors."""
import unittest

from super_agent import local_planner, local_work


class ModelReplyTests(unittest.TestCase):
    def test_markers_and_parse_failures_keep_each_callers_error_contract(self):
        for reader, start, end, error, missing, duplicate, invalid, constant in [
            (local_planner.parse_suggestions, local_planner.SUGGESTIONS_START, local_planner.SUGGESTIONS_END,
             local_planner.OutlineError, 'AI 没有按要求的格式回答，请再试一次', 'AI 返回的内容里有重复的项',
             'AI 返回的内容格式不对，请再试一次', 'AI 返回的内容格式不对'),
            (local_work.parse_result, local_work.RESULT_START, local_work.RESULT_END,
             local_work.WorkError, 'AI 没有按要求的格式汇报', 'AI 的汇报里有重复的项', 'AI 的汇报格式不对', 'AI 的汇报格式不对'),
        ]:
            for text, reason in [
                (start + '{}' + end + start, missing),
                (start + '{"x":{"y":1,"y":2}}' + end, duplicate),
                (start + '{' + end, invalid),
                (start + '{"x":NaN}' + end, constant),
            ]:
                with self.subTest(reader=reader.__name__, reason=reason):
                    with self.assertRaises(error) as caught:
                        reader(text)
                    self.assertIs(type(caught.exception), error)
                    self.assertEqual(str(caught.exception), reason)

    def test_last_complete_reply_and_limit_count_characters_in_the_whole_transcript(self):
        start, end = local_planner.SUGGESTIONS_START, local_planner.SUGGESTIONS_END
        tail = start + 'invalid' + end + '\n' + start + '{"suggestions":[]}' + end
        text = '前' * (local_planner.MAX_OUTPUT - len(tail)) + tail
        self.assertEqual(local_planner.parse_suggestions(text), {'suggestions': []})
        with self.assertRaisesRegex(local_planner.OutlineError, 'AI 没有返回可用的内容'):
            local_planner.parse_suggestions('多' + text)

    def test_markdown_fence_inside_markers_is_accepted(self):
        start, end = local_planner.SUGGESTIONS_START, local_planner.SUGGESTIONS_END
        fenced = f'{start}\n```json\n{{"suggestions": []}}\n```\n{end}'
        self.assertEqual(local_planner.parse_suggestions(fenced), {'suggestions': []})

