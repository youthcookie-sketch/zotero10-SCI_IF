# 本地期刊指标 · Zotero 10

使用本地 Excel 为个人文库集合更新 **JCR分区、影响因子、中科院分区、中科院Top**。先预览，确认后写入 Extra，并保存备份和结果报告。

**[下载 1.2.0 XPI](https://github.com/youthcookie-sketch/zotero10-SCI_IF/raw/refs/heads/main/journal-metrics-1.2.0.xpi)** · [使用说明](使用说明.md) · [更新记录](CHANGELOG.md) · [验证记录](docs/VALIDATION.md)

## 安装与使用

1. 下载 XPI，在 Zotero **工具 → 插件 → 齿轮 → 从文件安装插件** 中选择它。
2. 打开 **工具 → 更新分区和影响因子…**。环境检查发现缺少 Python 或 openpyxl 时，会先询问再尝试下载安装。
3. 新用户默认使用两份内置表格。升级保留原配置，也可展开设置，更换表格或恢复使用内置表格，再检查并保存。
4. 明确选择个人文库集合，核对是否包含子集合，生成预览，查看明细后确认写入。

## 兼容性与数据

- 当前版本面向 **Windows、Zotero 10.0.8 及以上 10.0.x、Python 3.9+**。实际验收环境为 Windows / Zotero 10.0.10；macOS/Linux 未适配。
- 内置 JCR 文件名为“2026年度…”，实际读取 **2025影响因子** 列；中科院表为 2025 年版本。文件名不等于指标年份。
- 匹配成功时只生成四项指标，清理旧版来源行；用户原有标题翻译、备注等 Extra 内容保留。未匹配条目不清空，部分匹配保留另一体系旧值。
- Excel 匹配与文献处理在本机完成。安装依赖需要网络；Zotero 自身同步可能上传已确认的文献修改。
- 当前安装包关闭插件后台自动更新；新版需手动下载 XPI 安装。

## 开发与维护

`src/` 是已发布 1.2.0 XPI 中的文本源码，未改变运行行为。为避免重复分发，表格只保留在原 XPI 内。

```sh
python tools/verify_package.py
python tools/build.py --output dist/journal-metrics-1.2.0.xpi
```

验证脚本使用 Python 标准库，检查发布包 SHA256、资源清单与源码一致性。构建从原包提取表格，更新源码清单后生成新包；不会覆盖原始发布包。改动运行行为应先提升版本并更新验证记录。

仓库现有 Apache-2.0 LICENSE 保持不变。第三方 Excel 数据的权利和使用范围不因代码许可证自动改变；参见 [数据说明](docs/DATA.md)。

English: A Windows Zotero 10 plugin for local Excel journal metrics, with preview, confirmed Extra updates, backups, and replaceable datasets.
