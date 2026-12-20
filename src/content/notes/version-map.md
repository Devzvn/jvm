---
title: 版本地图：从 Oak 到 JDK 27
section: 导引
order: 3
description: Java 三十年的大事记与虚拟机谱系，附 Class 文件版本对照和三条自查命令。
published: true
---

本文基线为 **JDK 25 LTS**（2025-09-16 GA），最新特性版本是 JDK 27（2026-09-15 GA），下一个 LTS 是 JDK 29（2027-09）。

## Java 发展的重大事件

- **1990 年代初**，Sun 计算机公司里由 Patrick Naughton、Mike Sheridan 和 James Gosling 领导的小组 Green Team，开发出一门新语言，命名为 oak，后来改名 Java。
- **1995 年**，Sun 正式发布 Java 和 HotJava 产品，Java 首次公开亮相。
- **1996 年 1 月 23 日**，Sun 发布 JDK 1.0。
- **1998 年**，JDK 1.2 发布。同年 Sun 发布 JSP/Servlet、EJB 规范，把 Java 分成 J2EE、J2SE、J2ME，标志着 Java 开始向企业、桌面和移动设备三个领域挺进。
- **2000 年**，JDK 1.3 发布，**HotSpot 虚拟机正式登场，成为 Java 的默认虚拟机**。
- **2002 年**，JDK 1.4 发布，古老的 Classic 虚拟机退出历史舞台。
- **2003 年底**，**Scala 正式发布**，同年 Groovy 也加入 Java 阵营。
- **2004 年**，JDK 1.5 发布，同时改名为 JavaSE 5.0。
- **2006 年**，JDK 6 发布。同年 **Java 开源并建立 OpenJDK**，**HotSpot 成为 OpenJDK 中的默认虚拟机**。
- **2007 年**，**Clojure** 加入 Java 平台。
- **2008 年**，Oracle 收购 BEA，**得到 JRockit 虚拟机**。
- **2009 年**，Twitter 宣布把后台大部分程序从 Ruby 迁移到 Scala，这是 Java 平台的又一次大规模应用。
- **2010 年**，Oracle 收购 Sun，获得 Java 商标和最有价值的 HotSpot。此时 Oracle 手握市场占用率最高的两款虚拟机 HotSpot 和 JRockit，并计划整合为 HotRockit。
- **2011 年**，JDK 7 发布。在 1.7u4 中**正式启用新的垃圾回收器 G1**。
- **2017 年**，JDK 9 发布，**将 G1 设为默认 GC，替代 CMS**。同年 **IBM 的 J9 开源**，形成 OpenJ9 社区。
- **2018 年**，Android 的 Java 侵权案判决，Google 赔偿 Oracle 88 亿美元。同年 Oracle 宣告 JavaEE 成为历史名词，JDBC、JMS、Servlet 赠予 Eclipse 基金会；**JDK 11 发布**，这是 LTS 版本，带来**革命性的 ZGC**，并调整了 JDK 授权许可。
- **2019 年**，JDK 12 发布，加入 Red Hat 领导开发的 **Shenandoah GC**。
- **2021 年**，**JDK 17 发布（LTS）**：密封类正式、强封装 JDK 内部 API（JEP 403），同时移除了实验性的 AOT 和 JIT 编译器。
- **2023 年**，**JDK 21 发布（LTS）**：**虚拟线程正式发布**（JEP 444）、分代 ZGC 登场（JEP 439）、记录模式与 switch 模式匹配正式。
- **2024 年**，JDK 22 发布，**Foreign Function & Memory API 正式**（JEP 454）；JDK 23 把**分代 ZGC 设为默认模式**（JEP 474）。
- **2025 年**，JDK 24 发布：**安全管理器永久禁用**（JEP 486）、紧凑对象头进入实验（JEP 450）、AOT 类加载（JEP 483）、JNI 使用需显式授权（JEP 472）。同年 **JDK 25（LTS）**发布：紧凑对象头产品化（JEP 519）、分代 Shenandoah（JEP 521）、Scoped Values 正式（JEP 506）。
- **2026 年**，JDK 26（3 月）、**JDK 27（9 月）**相继发布。JDK 27 把**紧凑对象头设为默认**，G1 在**所有环境**成为默认收集器。

![OpenJDK 与 Oracle JDK 的代码重合示意](/imgs/jvm/java-architecture/openjdk-vs-oracle-jdk.svg)

在 JDK 11 之前，OracleJDK 里还有一些 OpenJDK 没有的闭源功能。到 JDK 11 时，两者的代码已经可以认为实质完全一致。

## 发布节奏与 LTS

JDK 从 9 开始固定为每 6 个月一个特性版本（3 月和 9 月），每 3 年一个 LTS。当前时间线：

| 版本 | 发布日期 | LTS | 状态（2026-12） |
| --- | --- | --- | --- |
| 8 | 2014-03 | 是 | 仍在更新，老系统主力 |
| 11 | 2018-09 | 是 | 逐步退出 |
| 17 | 2021-09 | 是 | 大量系统在用 |
| 21 | 2023-09 | 是 | 当前主流 |
| 25 | 2025-09 | 是 | 最新 LTS |
| 26 | 2026-03 | 否 | 过渡版本 |
| 27 | 2026-09 | 否 | 最新特性版本 |
| 29 | 2027-09 | 是 | 下一个 LTS |

LTS 只是"厂商承诺长期提供更新"的标签，不是"功能更多"。非 LTS 版本里的特性会在下一个 LTS 里全部出现，所以看 27 的变化有意义，但不必急着上生产。

## JVM 发展历程

具体 JVM 的内存结构取决于实现。不同厂商的 JVM，或者同一厂商不同版本，都可能存在差异。下面这份谱系解释了为什么今天打开 JVM 参数列表，会看到一堆互相矛盾的选项。

### Sun Classic VM

1996 年 Java 1.0 时代，Sun 发布了 **Sun Classic VM**，**世界上第一款商用的 Java 虚拟机**，JDK 1.4 时被完全淘汰。

这款虚拟机内部**只提供解释器**。要用 JIT 编译器就得外挂，而一旦挂上 JIT，JIT 就会接管执行系统，解释器不再工作——**解释器和编译器不能配合工作**。现在的 HotSpot 内置了此虚拟机，只用它做对照。

这里有个值得想清楚的问题：**为什么不干脆全部用 JIT，把所有代码都翻译成机器指令再执行？**

因为把字节码翻译成机器指令要花时间。若每行代码都要先翻译，启动阶段必然出现一段明显卡顿。为了让响应时间不至于太长，就不能只依赖优化效果更好的即时编译器，而应该让解释器和 JIT 配合使用。

### Exact VM

为了解决 Classic VM 的问题，JDK 1.2 时 Sun 提供了 Exact VM。

Exact Memory Management，即**准确式内存管理**，也叫 Non-Conservative / Accurate Memory Management：虚拟机**知道内存里某个位置的数据具体是什么类型**。

因为有了准确式内存管理，Exact VM 摒弃了 Classic VM 基于句柄（Handle）的对象查找方式，每次定位对象少一次间接查找，执行性能显著提升。

它具备现代高性能虚拟机的雏形：**热点检测**、**编译器与解释器混合工作模式**。但只在 Solaris 平台短暂使用过，其他平台仍是 Classic VM，最终被 HotSpot 替换。

### HotSpot

HotSpot 是三大商用虚拟机之一，最初由一家名为 Longview Technologies 的小公司设计。1997 年被 Sun 收购，2009 年 Sun 被 Oracle 收购。JDK 1.3 时成为默认虚拟机。

它的市场地位至今无法撼动：Sun/Oracle JDK 和 OpenJDK 的默认虚拟机都是它；从服务器、桌面到移动端、嵌入式都有应用。（原稿有一句"HotSpot 有方法区，其他两个商用虚拟机没有方法区的概念"——这是**规范层面**的差异，J9 和 JRockit 用别的结构承担同样职责，不是真的不存类元数据。）

名字里的 HotSpot 指**热点代码探测技术**：

- 通过计数器找到最具编译价值的代码，触发即时编译或栈上替换。
- 让编译器与解释器协同工作，在最优的响应时间与最佳执行性能之间取得平衡。

### JRockit

BEA 的 JRockit 专注于服务器端应用，三大商用虚拟机之一。

它不太关注启动速度，因此**内部不包含解释器实现，全部代码都靠即时编译器编译后执行**。大量行业基准测试显示，JRockit 曾是世界上最快的 JVM，客户体验到的性能提升有些超过 70%，硬件成本降低达 50%。

JRockit 的优势是全面的运行时解决方案组合：

- **JRockit Real Time** 提供毫秒甚至微秒级的 JVM 响应时间，适合财务、军事指挥、电信网络。
- **MissionControl** 服务套件，以极低开销监控、管理和分析生产环境应用。

2008 年 BEA 被 Oracle 收购。Oracle 表达了整合两大虚拟机的工作，大致在 JDK 8 完成，方式是**在 HotSpot 基础上移植 JRockit 的优秀特性**——JFR（Java Flight Recorder）和 Mission Control 就是从这条线来的。

### J9 / OpenJ9

IBM 的 J9 全称 IBM Technology for Java Virtual Machine，内部代号 J9。市场定位与 HotSpot 接近，覆盖服务器端、桌面和嵌入式，广泛用于 IBM 的各种 Java 产品，也号称是世界上最快的 Java 虚拟机之一。

2017 年左右 IBM 发布开源版本，命名为 **OpenJ9**，交给 Eclipse 基金会管理，也称 Eclipse OpenJ9。它以**低内存占用和快速启动**见长，在容器场景里是一个实际可选的替代。

### KVM、CDC/CLDC HotSpot

Oracle 在 **Java ME** 产品线上的两款虚拟机是 CDC/CLDC HotSpot Implementation。KVM（Kilobyte VM）是 CLDC-HI 的早期产品。

移动领域今天的地位很尴尬，智能手机被 Android 和 iOS 两分天下。KVM 简单、轻量、高度可移植，在更低端设备上还维持着一片市场：智能控制器、传感器，以及功能机。

所有虚拟机的原则都是一个：一次编译，到处运行。

### Azul VM 与 Zing

前面三大"高性能 Java 虚拟机"跑在通用硬件上。Azul VM 和 BEA Liquid VM 是**与特定硬件平台绑定、软硬件配合的专有虚拟机**。

Azul VM 是 Azul Systems 在 HotSpot 基础上大量改造、运行于自家专有硬件 Vega 系统上的虚拟机。**每个实例可以管理至少数十个 CPU 和数百 GB 内存**，并提供在巨大内存范围内实现可控 GC 时间的收集器、专有硬件优化的线程调度。

2010 年 Azul 从硬件转向软件，发布 **Zing JVM**，在通用 x86 平台上提供接近 Vega 系统的特性。Zing 的 C4 收集器（Continuously Concurrent Compacting Collector）在低延迟领域至今有口碑。

### Liquid VM

Liquid VM 也是高性能虚拟机里的战斗机，由 BEA 开发，直接运行在自家 Hypervisor 系统上。

它就是后来的 JRockit VE（Virtual Edition）。**不需要操作系统支持**——它自己实现了专用操作系统的必要功能，如线程调度、文件系统、网络支持。随着 JRockit 终止开发，Liquid VM 项目也停止了。

### Apache Harmony

Apache 曾推出与 JDK 1.5、1.6 兼容的 Java 运行平台 Apache Harmony，由 IBM 和 Intel 联合开发。

它受到同样开源的 OpenJDK 压制，Sun 坚决不让 Harmony 获得 JCP 认证，最终于 2011 年退役，IBM 转而参与 OpenJDK。虽然没有大规模商用的案例，但**它的类库代码被吸纳进了 Android SDK**。

### Microsoft JVM

微软为了在 IE3 里支持 Java Applet，开发了 Microsoft JVM。它只能在 Windows 上运行，但确实是当时 Windows 下性能最好的 Java VM。

1997 年 Sun 以侵犯商标、不正当竞争为由起诉微软并胜诉，微软赔了不少钱，并在 Windows XP SP3 中抹掉了它。现在 Windows 上装的 JDK 都是 HotSpot。

### 阿里巴巴 AJDK

由 AliJVM 团队发布。阿里是国内使用 Java 最深入的公司之一，覆盖云计算、金融、物流、电商，需要解决高并发、高可用、分布式的复合问题。

**基于 OpenJDK 开发了自己的定制版本 AlibabaJDK**，简称 AJDK，是整个阿里 Java 体系的基石，也是国内第一个深度定制且开源的高性能服务器版 Java 虚拟机。

它的几个技术点值得知道：

- **GCIH（GC Invisible Heap）** 实现了 off-heap：把生命周期较长的 Java 对象从堆里移到堆外，GC 不管理 GCIH 内部的对象，以此降低回收频率、提升回收效率。
- GCIH 中的**对象还能在多个 JVM 进程间共享**。
- 使用 crc32 指令实现 JVM intrinsic，降低 JNI 调用开销。
- PMU hardware 的 Java profiling tool 和诊断协助功能。
- 针对大数据场景的 ZenGC。

AJDK 在阿里产品上性能很高，但**严重依赖 Intel CPU**，牺牲了兼容性换性能。它在淘宝、天猫上线，替换了 Oracle 官方 JVM。

### Dalvik VM 与 ART

Google 开发，用于 Android，在 Android 2.2 中提供了 JIT。

**Dalvik VM 只能叫虚拟机，不能叫"Java 虚拟机"**——它没有遵循 Java 虚拟机规范，不能直接执行 Java 的 Class 文件。

它**基于寄存器架构**，不是 JVM 的栈架构。执行的是编译后的 dex（Dalvik Executable）文件，效率比较高。dex 可以由 Class 文件转换而来，所以用 Java 语法写应用、直接用大部分 Java API 都没问题。

Android 5.0 用支持提前编译（AOT）的 **ART** 替换了 Dalvik。

### GraalVM

2018 年 4 月，Oracle Labs 公开 GraalVM，口号是"**Run Programs Faster Anywhere**"，与 1995 年 Java 的"write once, run anywhere"遥相呼应。

GraalVM 是在 HotSpot 基础上增强而成的**跨语言全栈虚拟机，可以作为"任何语言"的运行平台**：Java、Scala、Groovy、Kotlin、C、C++、JavaScript、Ruby、Python、R 等。它支持不同语言互相调用对方的接口和对象，也支持使用已有的本地库。

原理是把各语言的源码或中间格式通过解释器转换成 GraalVM 接受的中间表示。**Truffle 工具集**可以快速为新语言构建解释器，运行时还能做即时编译优化，获得比原生编译器更好的执行效率。

**如果说 HotSpot 有一天真的被取代，GraalVM 希望最大**，而 Java 的软件生态不会有丝毫变化。今天它更现实的价值是 **Native Image**：把应用提前编译成平台相关的可执行文件，启动时间从秒级降到毫秒级，代价是放弃了运行期的一些动态能力。

不过"取代 HotSpot 的 JIT"这条路在 JDK 27 断了。Graal 当年是以实验性 JIT 的形式通过 **JVMCI**（JVM Compiler Interface）挂在 HotSpot 上的，用 `-XX:+UseJVMCICompiler` 激活；**JDK 27 移除了 JVMCI**，同时删掉 `jdk.internal.vm.ci`、`jdk.graal.compiler`、`jdk.graal.compiler.management` 三个模块和所有名字含 JVMCI 的参数（JDK-8382582）。带这些参数启动会直接报未识别选项。GraalVM 本身还在，但它是一个独立发行版，不再是"插回 HotSpot 的编译器"。

### 总结

具体 JVM 的内存结构取决于实现，不同厂商、不同版本都可能有差异。本专栏默认以 **Oracle HotSpot** 为准。

## Class 文件版本对照

`.class` 第 8 个字节起的 major version 与 Java 版本是固定映射，排查 `UnsupportedClassVersionError` 时直接查表：

| Java 版本 | major version | 十六进制 |
| --- | --- | --- |
| 8 | 52 | `0x34` |
| 11 | 55 | `0x37` |
| 17 | 61 | `0x3d` |
| 21 | 65 | `0x41` |
| 25 | 69 | `0x45` |
| 26 | 70 | `0x46` |
| 27 | 71 | `0x47` |

规律是 `major = Java 版本 + 44`。虚拟机只接受**小于等于自己版本**的 class 文件：JDK 17 能跑 JDK 8 的 jar，反过来不行。

## 与本专栏相关的变化

只挑影响"内存结构、执行、GC、诊断"的变化，其余新语法不在范围内。

| 版本 | 变化 | 影响 |
| --- | --- | --- |
| 7 | 字符串常量池从方法区移到堆 | `String.intern()` 的容量开始受 `-Xmx` 约束 |
| 8 | 永久代被元空间取代 | `PermGen OOM` 的说法作废，改用 `-XX:MaxMetaspaceSize` |
| 8 | Lambda 与 `invokedynamic` 常规化 | 方法调用多了一种形态 |
| 9 | G1 成为服务端默认收集器 | "默认 Parallel"过期，CMS 开始退场 |
| 9 | 扩展类加载器改为平台类加载器 | `ExtClassLoader` 这个名字不再存在 |
| 11 | ZGC 以实验特性登场 | 低延迟收集器多了一个选项 |
| 14 | CMS 被移除 | 所有讲 CMS 调参的资料只能当历史读 |
| 15 | ZGC、Shenandoah 转正 | 低延迟收集器可上生产 |
| 17 | 强封装 JDK 内部 API | 反射改 `sun.*` 的代码开始大面积报错 |
| 21 | 虚拟线程正式发布 | 线程模型第一次变了 |
| 21 | 分代 ZGC 出现（实验） | ZGC 补上了年轻代 |
| 22 | FFM API 正式 | 调 native 不必再写 JNI |
| 23 | 分代 ZGC 成为默认模式 | "ZGC 不分代"的资料过期 |
| 24 | 安全管理器永久禁用 | `System.exit` 前的权限检查说法作废 |
| 24 | 紧凑对象头（实验）、AOT 类加载 | 对象布局与启动优化同时动 |
| 24 | 虚拟线程阻塞 `synchronized` 不再固定载体线程 | "虚拟线程遇到 synchronized 就退化"要加版本限定 |
| 25 | 紧凑对象头产品化（需显式开启） | 头从 96 位降到 64 位 |
| 25 | 分代 Shenandoah 出现 | Shenandoah 也有分代了 |
| 27 | G1 在**所有环境**成为默认 | 小堆、客户端场景也默认 G1 |
| 27 | 紧凑对象头**默认开启** | 新版本上"对象头 12 字节"直接错 |
| 27 | 结构化并发仍是预览 | 不要写进生产代码 |

## 三个命令自查

拿到一台机器，先确认版本，再谈结论。下面是一台装了 JDK 17 的机器上的真实输出：

```bash
java -version
```

<div class="run-result">
<p>运行结果</p>
<pre><code>java version "17.0.17" 2025-10-21 LTS
Java(TM) SE Runtime Environment (build 17.0.17+8-LTS-360)
Java HotSpot(TM) 64-Bit Server VM (build 17.0.17+8-LTS-360, mixed mode, sharing)</code></pre>
</div>

第三行的 `mixed mode` 是 HotSpot 的标志，意思是解释器与 JIT 混合执行；如果是 `interpreted mode`，说明 JIT 被关了（`-Xint`），性能会掉一个数量级。

再看默认收集器和对象头模式：

```bash
java -XX:+PrintFlagsFinal -version | grep -E "UseG1GC|UseZGC|UseCompactObjectHeaders"
```

参数名在不同版本间会增删（非分代 ZGC 在 JDK 24 已被移除），`grep` 没匹配到不代表出错，只代表这个版本没有这个开关。线上进程用 `jcmd` 查，不必重启：

```bash
jcmd <pid> VM.version
jcmd <pid> VM.flags
```

## 结论怎么用

看到一条 JVM 结论时，先问三件事：它讲的是**规范**还是**某个 HotSpot 版本的行为**；如果是后者，是哪个版本；这个版本现在还有没有人用。

按这个标准，前面那些"过期结论"其实都能救回来：`-XX:MaxPermSize` 在 JDK 7 上是对的，CMS 调优在 JDK 11 上有意义，对象头 12 字节在 JDK 21 上是默认值。真正错的是不分版本地讲。

后面每一篇都会在开头写明基于哪个版本。你可以默认：**没有特别说明时，讲的是 JDK 25 的 HotSpot**。
