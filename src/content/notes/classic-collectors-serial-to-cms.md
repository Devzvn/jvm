---
title: 从 Serial 到 CMS：四款经典收集器
section: 垃圾回收
order: 35
description: 分类维度、吞吐量与暂停时间的取舍、七款经典收集器的搭配关系，以及 Serial、ParNew、Parallel、CMS 各自的设计。
published: false
---

前三篇讲的是算法：怎么判死、怎么清、怎么组合。从这一篇开始讲产品——HotSpot 里真正能通过参数选中的收集器。它们不是算法的简单封装，每一款都在吞吐量和停顿之间做了一个明确的选择。

本文基于 **JDK 25 LTS** 的 HotSpot。默认收集器、参数可用性与日志格式的实测取自本机 `java 17.0.17`（Windows x64，G1）。

## 先分类，再看指标

垃圾收集器没有在规范中过多规定，可以由不同厂商、不同版本的 JVM 实现。JDK 迭代至今已经衍生出众多版本，从不同角度可以把它们分成不同类型。

### 按线程数分

按**垃圾回收线程数**，分为串行和并行：

![串行是一条 GC 线程独占，并行是多条 GC 线程同时干](/imgs/jvm/gc-collectors/image-20240111135411792.png)

**串行回收**指同一时间段内只允许一个 CPU 执行垃圾回收，此时工作线程被暂停，直至收集结束。

- 在单 CPU 或内存较小的硬件平台上，串行回收器的性能可以超过并行和并发回收器。所以**串行回收默认应用在 Client 模式的 JVM 中**。
- 在并发能力强的 CPU 上，并行回收器的停顿时间短于串行。

**并行回收**可以运用多个 CPU 同时执行回收，提升应用吞吐量，但仍然和串行一样采用独占式，使用 STW 机制。

### 按工作模式分

![并发式与独占式的时间轴：前者与用户线程交替，后者全停](/imgs/jvm/gc-collectors/v2-9f2941e2fb6da0acbd104fff502c2847_720w-1605448654420.jpg)

- **并发式**：与应用程序线程交替工作，尽可能减少停顿时间。
- **独占式**（Stop The World）：一旦运行，停止应用中所有用户线程，直到回收过程完全结束。

### 按碎片处理方式分

- **压缩式**：回收完成后对存活对象进行压缩整理，消除碎片。
- **非压缩式**：不做这一步。

### 按工作内存区间分

分为年轻代收集器和老年代收集器。这个维度最实在：**同一款收集器通常只负责一个分代**，除了 G1 和 ZGC 这类整堆收集器。

### 评估指标

- **吞吐量**：运行用户代码的时间占总运行时间的比例（总运行时间 = 程序运行时间 + 内存回收时间）。
- **垃圾收集开销**：吞吐量的补数，GC 时间与总时间的比例。
- **暂停时间**：执行 GC 时工作线程被暂停的时间。
- **收集频率**：相对于应用执行，收集操作发生的频率。
- **内存占用**：Java 堆区所占的内存大小。
- **快速**：一个对象从诞生到被回收所经历的时间。

吞吐量、暂停时间、内存占用三者构成一个"不可能三角"。**一款优秀的收集器通常最多同时满足其中两项。**

### 吞吐量

吞吐量 = 运行用户代码时间 /（运行用户代码时间 + 垃圾收集时间）。

> 比如虚拟机总共运行 100 分钟，其中垃圾收集花掉 1 分钟，吞吐量就是 99%。

这种情况下应用能容忍较高的暂停时间，因此高吞吐量的应用有更长的时间基准，快速响应不必考虑。

![吞吐量优先：6 秒里只停顿两次，每次 200ms，总停顿 400ms](/imgs/jvm/gc-collectors/image-20250608162344348.png)

### 暂停时间

"暂停时间"指一个时间段内应用线程暂停、让 GC 线程执行的状态。GC 期间 100 毫秒的暂停，意味着这 100 毫秒内没有应用线程是活动的。

![低延迟优先：6 秒里停顿六次，每次 100ms，总停顿 600ms](/imgs/jvm/gc-collectors/image-20250608162355573.png)

两张图放在一起看很有意思：**低延迟方案的总停顿反而更长（600ms 对 400ms），但单次更短**。这就是取舍——用户感知的是单次卡顿，不是一天累计停顿了多少毫秒。

### 吞吐量 vs 暂停时间

高吞吐量较好，因为这让最终用户感觉只有应用线程在做"生产性"工作。低暂停时间较好，因为从用户角度看，不管是 GC 还是其他原因导致应用挂起，始终是不好的。**有时候甚至短暂的 200 毫秒暂停都可能打断终端体验**，这对交互式应用尤其重要。

不幸的是两者是一对相互竞争的目标：

- 以吞吐量优先 → 必然需要降低回收频率，但这样每次 GC 需要更长的暂停时间。
- 以低延迟优先 → 为了降低单次暂停，只能频繁回收，这又引起年轻代内存缩减和吞吐量下降。

设计或使用 GC 时，必须确定目标：一款算法只可能针对两个目标之一，或尝试找到折衷。现在的事实标准是：**在最大吞吐量优先的情况下，降低停顿时间**。

## 七款经典收集器

![四种代表收集器的线程模型对比：Serial 单线程、Parallel 多线程、CMS 并发、G1 分区](/imgs/jvm/gc-collectors/v2-77279cd141097b7ceacfc9c2006c4558_720w.jpg)

这张图把四款代表收集器的线程模型画在一起：Serial 一条线、Parallel 多条线同时、CMS 的 GC 线程与用户线程交错、G1 分 region 处理。**"串行/并行/并发"不是三款产品，而是三种线程组织方式**。

### 发展史

- **1999 年**，随 JDK 1.3.1 一起来的是串行方式的 **Serial GC**，第一款 GC。ParNew 是它的多线程版本。
- **2002 年前后**，**Parallel GC** 和 **CMS**（Concurrent Mark Sweep）随 JDK 1.4 系列发布。Parallel GC 在 JDK 6 之后成为 HotSpot 默认 GC。

  > 原稿把这一步记作"2002 年 2 月 26 日随 JDK 1.4.2 发布"。时间线对不上：JDK 1.4.0 是 2002 年 2 月，1.4.2 要到 2003 年。准确的说法是这两款收集器在 JDK 1.4 系列里出现、在 1.4.2 前后稳定下来，不必记到某一天。
- **2012 年**，JDK 1.7u4 中 **G1** 可用。
- **2017 年**，JDK 9 中 G1 变成默认收集器，替代 CMS（JEP 248）。
- **2018 年 3 月**，JDK 10 中 G1 的并行完整回收实现，改善最坏情况下的延迟。
- **2018 年 9 月**，JDK 11 引入 **Epsilon**（No-Op 回收器）和 **ZGC**（实验性，JEP 318 / JEP 333）。
- **2019 年 3 月**，JDK 12 增强 G1（自动归还未用堆内存给操作系统），引入 **Shenandoah**（实验性，JEP 189）。
- **2019 年 9 月**，JDK 13 增强 ZGC（同样支持归还内存）。
- **2020 年 3 月**，JDK 14 删除 CMS（JEP 363），扩展 ZGC 到 macOS 和 Windows。

补上原稿之后的变化：

| 版本 | 事件 |
| --- | --- |
| JDK 15 | ZGC（JEP 377）、Shenandoah（JEP 379）转为正式特性 |
| JDK 21 | 分代 ZGC（JEP 439） |
| JDK 23 | 分代模式成为 ZGC 默认（JEP 474） |
| JDK 24 | 移除 ZGC 的非分代模式（JEP 490） |
| JDK 27 | **G1 在所有环境中成为默认**，包括单 CPU 和小内存机器（JEP 523） |

最后一条值得单独注意：在此之前，单 CPU 或内存小于约 1792MB 的机器默认用 Serial GC。JDK 27 之后，**"默认收集器"这件事在所有环境下统一成 G1**。

### 七款经典收集器与分代的关系

新生代收集器：**Serial、ParNew、Parallel Scavenge**；
老年代收集器：**Serial Old、Parallel Old、CMS**；
整堆收集器：**G1**。

![七款收集器与新生代、老年代的对应关系](/imgs/jvm/gc-collectors/ch17-seven-collectors.jpg)

### 组合关系

![收集器的组合关系：连线表示可以搭配](/imgs/jvm/gc-collectors/ch17-collector-combinations.jpg)

两个收集器间有连线，表明可以搭配使用：Serial/Serial Old、Serial/CMS、ParNew/Serial Old、ParNew/CMS、Parallel Scavenge/Serial Old、Parallel Scavenge/Parallel Old、G1。

其中 **Serial Old 作为 CMS 出现 Concurrent Mode Failure 失败时的后备预案**。

这张图上还有几条"曾经可以、后来不行"的线，是版本淘汰的直接记录：

| 组合 | 变化 |
| --- | --- |
| Serial + CMS、ParNew + Serial Old | JDK 8 声明废弃（JEP 173），JDK 9 取消支持（JEP 214） |
| Parallel Scavenge + Serial Old | JDK 14 弃用（JEP 366），后续移除 |
| CMS | JDK 14 删除（JEP 363） |

为什么 CMS 不能和 Parallel Scavenge 搭配？**因为 Parallel Scavenge 的底层框架和其他收集器不同**，它的对象分配、结构定义都是独立的一套，无法与 CMS 的 barrier 机制配合。

### 怎么查看默认收集器

两种方式：

```bash
java -XX:+PrintCommandLineFlags -version
jinfo -flag UseG1GC <pid>
```

本机 JDK 17 的输出（截取相关部分）：

<div class="run-result">
<p>运行结果</p>
<pre><code>-XX:ConcGCThreads=4 -XX:G1ConcRefinementThreads=15 -XX:+UseG1GC ...
java version "17.0.17" 2025-10-21 LTS</code></pre>
</div>

`-XX:+UseG1GC` 直接写在命令行参数里——这就是 `PrintCommandLineFlags` 的用处：它打印的是**虚拟机实际生效的、由人或者人体工学决定的参数**，不是默认值表。

![JDK 8 时代查看默认收集器：PrintCommandLineFlags 输出 UseParallelGC](/imgs/jvm/gc-collectors/image-20201124093955337.png)

原稿这张图是 JDK 8 的输出，那时默认是 `-XX:+UseParallelGC`。同一个命令，两个版本给出不同答案，正好说明**"默认收集器"是版本相关的**。

## Serial：串行回收

Serial 是最基本、历史最悠久的收集器，JDK 1.3 之前回收新生代的唯一选择。

**Serial 采用复制算法、串行回收和 STW 机制执行内存回收。**

除了年轻代，Serial 还提供用于老年代的 **Serial Old**，同样采用串行回收和 STW，只是算法换成**标记-整理**。

- Serial Old 是 Client 模式下默认的老年代收集器。
- Server 模式下它主要有两个用途：与 Parallel Scavenge 配合，或作为 CMS 的后备方案。

![Serial 与 Serial Old：新生代复制、老年代标记-整理，全程单线程](/imgs/jvm/gc-collectors/v2-462d0455b1f5cafaa29f71abd0097f7b_720w.jpg)

它是个单线程收集器，但"单线程"的意义不只是**只用一条 GC 线程**，更重要的是**收集时必须暂停其他所有工作线程**，直到收集结束。

优势是**简单而高效**：没有线程交互的开销，专心做收集，单线程效率最高。运行在 Client 模式下的虚拟机是个不错的选择。

用户桌面应用场景中，可用内存一般不大（几十 MB 到一两百 MB），可以在较短时间内完成收集（几十 ms 到一百多 ms），只要不频繁发生，串行回收是可以接受的。

`-XX:+UseSerialGC` 指定年轻代和老年代都用串行收集器，等价于新生代 Serial + 老年代 Serial Old。

现在基本不用串行了，而且它只在单核场景才有优势——今天连手机都不是单核。对交互性强的应用，这款收集器不能接受，Web 应用一般不会采用。

## ParNew：并行回收

如果说 Serial 是年轻代的单线程收集器，ParNew 就是它的**多线程版本**。

- `Par` 是 Parallel 的缩写；
- `New` 表示只能处理新生代。

除了采用**并行回收**，两款收集器几乎没有任何区别。ParNew 在年轻代同样采用**复制算法**和 STW 机制。它曾经是很多 Server 模式下 JVM 的新生代默认收集器。

![ParNew：新生代复制算法，多条 GC 线程并行](/imgs/jvm/gc-collectors/v2-318d86dc0f5c64064c1e7ffc37972f64_720w.jpg)

- 对新生代，回收频繁，用并行方式高效。
- 对老年代，回收次数少，用串行方式节省资源（并行需要线程切换，串行可以省掉）。

**并行不一定更快**：ParNew 在多 CPU 环境下能充分利用多核快速完成收集，但在**单 CPU 环境下不比 Serial 高效**。Serial 不需要频繁任务切换，有效避免了多线程交互的额外开销。

除 Serial Old 外，曾经只有 ParNew 能与 CMS 配合工作。参数 `-XX:+UseParNewGC` 手动指定，`-XX:ParallelGCThreads` 限制线程数（默认与 CPU 数相同）。

### 这一款已经不能选了

`-XX:+UseParNewGC` 在 **JDK 9 弃用、JDK 10 移除**（JDK-8151084）。本机 JDK 17 实测：

<div class="run-result">
<p>运行结果</p>
<pre><code>$ java -XX:+UseParNewGC -version
Unrecognized VM option 'UseParNewGC'
Error: Could not create the Java Virtual Machine.</code></pre>
</div>

不是警告，是**启动失败**。CMS 在 JDK 14 删除后，ParNew 失去了唯一的搭档，今天没有任何参数能选中它。它留在教材里的价值是解释"并行回收"这一档，而不是配置选项。

## Parallel：吞吐量优先

Parallel Scavenge 同样采用**复制算法、并行回收和 STW 机制**。

那它的出现是否多此一举？

- 与 ParNew 不同，Parallel Scavenge 的目标是达到**一个可控制的吞吐量**（Throughput），也被称为**吞吐量优先**的收集器。
- **自适应调节策略**也是它与 ParNew 的一个重要区别。

高吞吐量可以高效利用 CPU 时间，尽快完成运算任务，主要**适合在后台运算、不需要太多交互的任务**，常见于服务器环境。例如批量处理、订单处理、工资支付、科学计算。

JDK 1.6 提供了用于老年代的 **Parallel Old**，代替 Serial Old。Parallel Old 采用**标记-整理**，同样基于并行回收和 STW。

![Parallel Scavenge + Parallel Old：两代都并行，目标吞吐量](/imgs/jvm/gc-collectors/v2-7c34a443fc5c408f7bdc2891d635f7d0_720w.jpg)

在吞吐量优先的场景中，Parallel + Parallel Old 的组合在 Server 模式下性能不错。**Java 8 的默认就是它**。

### 参数配置

| 参数 | 作用 |
| --- | --- |
| `-XX:+UseParallelGC` | 年轻代使用 Parallel 并行收集器 |
| `-XX:+UseParallelOldGC` | 老年代使用并行收集器 |
| `-XX:ParallelGCThreads` | 年轻代并行收集线程数，一般与 CPU 数相等 |
| `-XX:MaxGCPauseMillis` | 最大停顿时间（毫秒） |
| `-XX:GCTimeRatio` | GC 时间占总时间的比例，等于 1/(N+1)，默认 99 |
| `-XX:+UseAdaptiveSizePolicy` | 开启自适应调节 |

几个细节：

- 前两个参数**互相激活**：开启一个，另一个也会被开启。
- 线程数默认规则：CPU 少于 8 个时等于 CPU 数；大于 8 个时等于 `3 + [5 * CPU_Count] / 8`。
- `MaxGCPauseMillis` 会为了达成目标去调整堆大小或其他参数，**使用需谨慎**——它可能牺牲吞吐量。
- `GCTimeRatio` 默认 99，即 GC 时间不超过 1%。它和 `MaxGCPauseMillis` 有一定矛盾：停顿越长，越容易超过设定比例。
- `UseAdaptiveSizePolicy` 下，年轻代大小、Eden/Survivor 比例、晋升年龄都会被自动调整，以在堆大小、吞吐量和停顿之间找平衡点。手动调优困难时，只指定最大堆、目标吞吐量和停顿时间，让虚拟机自己调。

## CMS：低延迟

JDK 1.5 时期，HotSpot 推出了在**强交互应用**中几乎有划时代意义的 **CMS**（Concurrent-Mark-Sweep）。**它是 HotSpot 第一款真正意义上的并发收集器，第一次实现了让垃圾收集线程与用户线程同时工作。**

CMS 的关注点是尽可能缩短用户线程的停顿时间。停顿越短越适合交互式程序，良好的响应速度能提升体验。

- 很大一部分 Java 应用集中在互联网站或 B/S 系统的服务端，这类应用尤其重视响应速度，希望停顿最短。CMS 非常符合这类需求。

CMS 采用**标记-清除**算法，也会 STW。

它无法与 JDK 1.4.0 中已存在的 Parallel Scavenge 配合，所以在 JDK 1.5 中用 CMS 收老年代时，新生代只能选 ParNew 或 Serial。在 G1 出现之前，CMS 使用非常广泛。

![CMS 的四个阶段：初始标记、并发标记、重新标记、并发清除](/imgs/jvm/gc-collectors/v2-7a3654e5bafb8096d9ea14fb5e967eb8_720w.jpg)

整个过程分四个主要阶段：

| 阶段 | 做什么 | 是否 STW | 耗时 |
| --- | --- | --- | --- |
| **初始标记** | 只标记 GC Roots 能**直接关联**到的对象 | 是 | 非常快 |
| **并发标记** | 从直接关联对象开始遍历整个对象图 | 否 | 较长 |
| **重新标记** | 修正并发标记期间因用户线程继续运行而变动的标记记录 | 是 | 比初始标记稍长，远短于并发标记 |
| **并发清除** | 清理判定已死亡的对象，释放空间 | 否 | — |

**涉及 STW 的主要是初始标记和重新标记**。最耗费时间的并发标记与并发清除都不需要暂停，所以整体回收是低停顿的。

这也说明目前所有收集器都做不到完全不需要 STW，只能尽可能缩短暂停。

CMS 在垃圾收集阶段用户线程没有中断，所以**回收过程中必须确保应用有足够内存可用**。因此它不能像其他收集器那样等老年代几乎填满再收，而是**当堆内存使用率达到某一阈值时就开始回收**。如果运行期间预留的内存无法满足程序需要，就会出现一次 **Concurrent Mode Failure**，虚拟机启动后备预案：临时启用 Serial Old 重新收集老年代，停顿时间就长了。

CMS 采用标记-清除，回收后必然产生碎片，为新对象分配时**无法使用指针碰撞，只能用空闲列表**：

![CMS 回收后的内存：存活对象之间夹着空洞，分配要查空闲列表](/imgs/jvm/gc-collectors/image-20240111135632044.png)

### 为什么 CMS 不用标记-压缩

答案很简单：**并发清除的时候，如果用 Compact 整理内存，用户线程正在使用的内存怎么办？**

要保证用户线程继续执行，前提是它运行的资源不受影响。标记-压缩需要移动对象、修改所有引用，这必须停掉用户线程才能做——Mark-Compact 更适合 STW 场景。CMS 选择了"不停顿"，就只能接受碎片。

### 优缺点

**优点**：并发收集、低延迟。

**缺点**：

- **会产生内存碎片**，并发清除后用户线程可用空间不足。无法分配大对象时，不得不提前触发 Full GC。
- **对 CPU 资源非常敏感**。并发阶段虽不导致停顿，但占用一部分线程会让应用变慢，总吞吐量降低。
- **无法处理浮动垃圾**。并发标记期间用户线程继续运行产生的新垃圾，CMS 无法标记，只能留到下一次 GC 释放。这也可能导致 Concurrent Mode Failure 和另一次 Full GC。

"浮动垃圾"是并发收集的固有代价：**一边标记一边还在产生垃圾，标记结果注定不完整**。所有并发收集器都要为此留出余量，G1 的 SATB、ZGC 的染色指针都是不同的处理方式。

### 参数

| 参数 | 作用 |
| --- | --- |
| `-XX:+UseConcMarkSweepGC` | 手动指定 CMS；开启后自动打开 `UseParNewGC` |
| `-XX:CMSInitiatingOccupancyFraction` | 堆内存使用率阈值，达到即开始回收 |
| `-XX:+UseCMSCompactAtFullCollection` | Full GC 后压缩整理，避免碎片 |
| `-XX:CMSFullGCsBeforeCompaction` | 执行多少次 Full GC 后压缩一次 |
| `-XX:ParallelCMSThreads` | CMS 线程数 |

阈值在 JDK 5 及以前默认 **68**，**JDK 6 及以上默认 92**。内存增长缓慢时可以调大，降低触发频率；增长很快则应该调低，避免频繁触发老年代串行收集。**通过这个选项可以有效降低 Full GC 的执行次数。**

`UseCMSCompactAtFullCollection` 的代价是压缩无法并发，停顿变长。CMS 默认线程数是 `(ParallelGCThreads + 3) / 4`，CPU 紧张时这个开销会让回收阶段的应用性能变得很糟。

### 三款收集器的取舍口诀

- 想最小化内存和并行开销 → **Serial**
- 想最大化吞吐量 → **Parallel**
- 想最小化中断或停顿时间 → **CMS**

### CMS 的结局

- **JDK 9**：CMS 被标记为废弃（JEP 291）。用 `-XX:+UseConcMarkSweepGC` 会收到警告，提示未来会废弃。
- **JDK 14**：删除 CMS（JEP 363）。原稿记录的行为是：不报错，只给 Warning，JVM 自动回退到默认 GC 继续启动。
- **JDK 17 及以后**：参数从识别表里彻底移除。本机实测：

<div class="run-result">
<p>运行结果</p>
<pre><code>$ java -XX:+UseConcMarkSweepGC -version
Unrecognized VM option 'UseConcMarkSweepGC'
Error: Could not create the Java Virtual Machine.</code></pre>
</div>

原稿那句"不会报错，只是警告"只在 JDK 14 成立。**从某个版本开始，废弃参数会从"警告并忽略"变成"未识别并退出"**，升级前必须清理启动脚本。第 27 篇的 JVMCI 参数也是同一种情况。

## 结论

- 分类的四个维度里，"按内存区间"最实用：除 G1/ZGC 外，一款收集器只负责一个分代。
- 吞吐量和暂停时间是对立目标；低延迟方案的总停顿可能更长，但单次更短，用户感知的是后者。
- 七款经典收集器中，Serial 单线程、ParNew 多线程、Parallel 追求吞吐、CMS 追求低延迟，G1 整堆。
- 组合关系随版本收缩：JDK 8/9 废弃两条、JDK 14 删 CMS、后续删 Parallel+Serial Old。
- `-XX:+PrintCommandLineFlags` 打印的是实际生效的收集器参数，JDK 8 是 UseParallelGC，JDK 17 是 UseG1GC，JDK 27 起全环境 G1。
- CMS 四阶段里只有初始标记和重新标记停顿；不用标记-压缩是因为"并发期间不能移动对象"，代价是碎片和浮动垃圾。
- `-XX:+UseParNewGC`（JDK 10 移除）和 `-XX:+UseConcMarkSweepGC`（JDK 14 删除、后续彻底移除）在今天的 JVM 上会让进程**启动失败**。
