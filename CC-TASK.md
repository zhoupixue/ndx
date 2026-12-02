# 给 Claude Code 的任务：工作流文件清除 ndx5s 字样

仓库已改名为 ndx，全仓只剩三个工作流文件里还有 6 处 `ndx5s`。请按下表逐项替换，只改这三个文件，不要动其他任何文件（尤其不要动 `ndx_daily.py`，它有哈希锁）。

## .github/workflows/daily.yml

1. 第 1 行：`name: NDX5S daily close` → `name: NDX daily close`
2. 第 5 行触发路径：从 paths 列表中删掉 `'scripts/sync_alert_data.py', ` 这一项（该脚本已删除），改为：
   `paths: ['web/**', 'scripts/build_site.py', 'scripts/update_daily.py']`
3. 第 13 行：`group: ndx5s-production` → `group: ndx-production`
4. 提交信息一行：`git commit -m 'Update NDX5S after market close'` → `git commit -m 'Update NDX after market close'`

## .github/workflows/qdii.yml

1. 第 10 行：`group: ndx5s-production` → `group: ndx-production`（须与 daily.yml 保持同一个并发组名）
2. 步骤名：`- name: Catch up missed NDX5S report` → `- name: Catch up missed NDX report`

## .github/workflows/check.yml

1. 第 1 行：`name: Validate NDX5S` → `name: Validate NDX`

## 改完验证

1. `grep -ri ndx5s .github/workflows/` 必须零结果。
2. 三个 YAML 文件能正常解析（例如 `python3 -c "import yaml,glob; [yaml.safe_load(open(f)) for f in glob.glob('.github/workflows/*.yml')]"`）。
3. `python -m unittest discover -s tests` 全部通过（本次改动不涉及代码，测试应与改前一致）。

## 提交

- 一个提交推上 main，建议信息：`Workflows: rename ndx5s to ndx, drop deleted sync script from trigger paths`
- 本说明文件 `CC-TASK.md` 在同一次提交里删除（任务完成即撤）。
