# AWS Agent Toolkit and the Amplify skill

This app was built with the `aws-amplify` skill from the AWS Agent Toolkit installed, against Amplify Gen 3.

```
$ aws agent-toolkit add-skill --skill-name aws-amplify
$ aws agent-toolkit list-installed-skills
"name": "aws-amplify", "path": ".claude/skills/aws-amplify/SKILL.md"     (output trimmed to the skill)
```

What it changed in this repository:

| From the skill | Where it ended up |
|---|---|
| Start with the local stack; it needs no AWS account | Everything in `migrations/` and `test/db/` was written against `aws amplifygen3 local run` |
| For facts about private rows, never open the table with `using (true)`; answer from a definer function in `public` | The whole security model. Nine tables with no policies and no grants. Twenty functions for the phones, four that only the worker's role may call |
| Pin `search_path` on definer functions and grant `execute` by name | Every function in `migrations/` |
| Code outside the browser connects with an IAM role, not a stored key | `functions/wake` has the permission `amplifygen3:Connect` on one branch and holds no database key. The public function, `functions/bell`, can't reach the database at all |
| Give the browser the backend URL and publishable key through the build | `vite.config.ts` |
| `aws amplifygen3 local db lint` | Found one unindexed foreign key. Its other warnings say that no signed-out role can reach the tables, which is the point |
