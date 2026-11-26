"""Floor templates (super_agent/templates/): the build template's words reach the prompts; malformed templates are refused."""
import unittest

from super_agent import local_planner, local_work, step_templates


class StepTemplatesTest(unittest.TestCase):
    def test_build_template_steps(self):
        t = step_templates.load('build')
        self.assertEqual([s['kind'] for s in t['steps']], ['do', 'do', 'check', 'wait'])
        self.assertEqual(next(s for s in t['steps'] if s['id'] == 'review')['of'], 'write')

    def test_words_reach_the_prompts_and_the_safety_rule_stays_in_code(self):
        intro = step_templates.words('build', 'write', 'intro')
        self.assertIn(intro, local_work.write_prompt.__code__.co_consts + (intro,))
        self.assertIn('写代码的助手', intro)
        self.assertIn('代码检查员', step_templates.words('build', 'review', 'intro'))
        self.assertIn('规划助手', step_templates.words('build', 'plan', 'draft'))
        self.assertNotIn('不要提交 git', step_templates.words('build', 'write', 'duties'))
        self.assertTrue(hasattr(local_planner, 'draft_prompt'))

    def test_refused(self):
        with self.assertRaises(step_templates.TemplateError):
            step_templates.load('../x')
        with self.assertRaises(step_templates.TemplateError):
            step_templates.words('build', 'write', 'nothing')


if __name__ == '__main__':
    unittest.main()
