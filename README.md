# JVM

一份中文 JVM 笔记，按导引、类文件与字节码、类加载机制、运行时数据区、执行引擎、垃圾回收、监控与调优七组组织。正文来自 `D:/study/language/JVM`，页面与构建基于 `notes-template`。

## 读法

先读「导引」拿到版本坐标和整体结构，再顺着 Class 文件 → 类加载 → 运行时数据区读到执行引擎与垃圾回收，最后进监控与调优。组内顺序即建议的阅读顺序。

所有示例以 **JDK 25 LTS（2025-09）的 HotSpot** 为基线，JDK 27（2026-09，非 LTS）的行为差异在正文里单独标注。代码、参数和工具输出都在 `java -version` 为 25 的环境下验证过。

## 结构

```
src/content/notes/*.md   正文，文件名即网址
public/imgs/jvm/         正文配图
src/site.ts              站名、作者、分组
```

分组名与文章 frontmatter 的 `section` 一一对应；`order` 从 1 连续递增。未写完的篇目设 `published: false`，首页显示为「即将发布」，不会生成正文页。

## 本地预览

需要 Node.js 22.12 或更高版本。

```bash
npm install
npm run dev
```

```bash
npm run build
npm run preview
```

## 发布路径

发布到 `https://devzvn.github.io/jvm/`，工作流会自动加上对应的 `base`。
