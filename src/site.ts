export interface SectionMeta {
  title: string;
  num: string;
  subtitle: string;
  accent: string;
  accentMuted: string;
  tagClass: string;
}

/** 专栏的站名和分组写在这里，文章放在 src/content/notes。 */
export const site = {
  name: 'JVM',
  description:
    '一份中文 JVM 笔记：以 JDK 25 LTS 为基线，从 Class 文件、类加载、运行时数据区一路读到垃圾回收与线上诊断。',
  author: 'Devzvn',
  authorRole: '把虚拟机讲成可以动手验证的页面',
  authorUrl: 'https://github.com/Devzvn',
  githubUrl: 'https://github.com/Devzvn/jvm',
  /** 形如 owner/name。填写后，首页显示 Star，笔记页出现「在 GitHub 编辑」。 */
  githubRepo: 'Devzvn/jvm',
  githubLabel: '仓库',
  eyebrow: '博客专栏',
  lead: '从字节码读到垃圾回收，把 JVM 从背下来的结论变成能复现、能调、能解释的手艺。',
  summary:
    '44 篇，按导引、类文件、类加载、运行时数据区、执行引擎、垃圾回收、监控调优七组展开。\n基线 JDK 25 LTS，JDK 27 的差异单独标注。',
  status: '持续整理 · JDK 25 LTS 基线',
  formats: '字节码实例、参数实测、GC 日志与诊断链路',
  routeTitle: '建议的阅读顺序',
  routeHint:
    '先读导引拿到版本与整体结构，再顺着类文件 → 类加载 → 运行时数据区读到执行引擎、垃圾回收，最后进监控与调优。',
  routeFootLabel: '',
  routeFootLink: '',
  directoryTitle: '专栏目录',
  directoryHint: '按七个分组排列，组内顺序即建议的阅读顺序。',
  year: 2026,
  styleSourceName: 'Deep Agents 实战',
  styleSourceUrl: 'https://github.com/datawhalechina/deepagents-in-action',
};

export const sections: SectionMeta[] = [
  {
    title: '导引',
    num: 'I',
    subtitle: 'JVM 解决的到底是什么问题，以及今天该看哪个版本',
    accent: '#1a1a2e',
    accentMuted: 'rgba(26,26,46,0.06)',
    tagClass: 'bg-ink text-white',
  },
  {
    title: '类文件与字节码',
    num: 'II',
    subtitle: '虚拟机的输入：Class 文件的结构与指令集',
    accent: '#b8860b',
    accentMuted: 'rgba(184,134,11,0.06)',
    tagClass: 'bg-gold text-white',
  },
  {
    title: '类加载机制',
    num: 'III',
    subtitle: 'class 文件如何变成方法区里的一个类',
    accent: '#2b6cb0',
    accentMuted: 'rgba(43,108,176,0.06)',
    tagClass: 'bg-accent text-white',
  },
  {
    title: '运行时数据区',
    num: 'IV',
    subtitle: '线程私有区与共享区：栈、堆、方法区与常量池',
    accent: '#2f6f4e',
    accentMuted: 'rgba(47,111,78,0.06)',
    tagClass: 'bg-ink text-white',
  },
  {
    title: '执行引擎',
    num: 'V',
    subtitle: '字节码怎样被执行，JIT 又优化了什么',
    accent: '#8a4b2f',
    accentMuted: 'rgba(138,75,47,0.06)',
    tagClass: 'bg-ink text-white',
  },
  {
    title: '垃圾回收',
    num: 'VI',
    subtitle: '对象如何被判死、回收与整理',
    accent: '#6b4f8a',
    accentMuted: 'rgba(107,79,138,0.06)',
    tagClass: 'bg-ink text-white',
  },
  {
    title: '监控与调优',
    num: 'VII',
    subtitle: '参数、工具与线上问题的一条完整链路',
    accent: '#1f6f78',
    accentMuted: 'rgba(31,111,120,0.06)',
    tagClass: 'bg-accent text-white',
  },
];

export function sectionMeta(title: string): SectionMeta {
  return (
    sections.find((section) => section.title === title) ?? {
      title,
      num: '·',
      subtitle: '',
      accent: '#1a1a2e',
      accentMuted: 'rgba(26,26,46,0.06)',
      tagClass: 'bg-ink text-white',
    }
  );
}
