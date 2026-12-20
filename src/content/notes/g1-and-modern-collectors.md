---
title: G1 与新一代收集器：Region、RSet、Shenandoah 与 ZGC
section: 垃圾回收
order: 36
description: G1 为什么叫 Garbage First、Region 与 RSet 怎么工作、混合回收的阈值，以及 Shenandoah、ZGC、Epsilon 各自的位置。
published: false
---

上一篇的四款收集器都在"整个新生代"或"整个老年代"上工作。G1 换了基本单位：把堆切成上千个 Region，每次挑垃圾最多的那些收。这个改动让停顿第一次变成可以"预算"的东西。

这一篇讲 G1 的结构与回收过程，然后看它之后的两款低延迟收集器，以及今天该怎么做选择。

本文基于 **JDK 25 LTS** 的 HotSpot。G1 日志、ZGC 日志、Epsilon 行为与 Shenandoah 可用性的实测取自本机 `java 17.0.17`（Windows x64）。

## 为什么还要 G1

原因不复杂：应用应对的业务越来越庞大复杂、用户越来越多，**没有 GC 就不能保证应用正常进行，而经常造成 STW 的 GC 又跟不上需求**，所以才会不断尝试优化。

G1（Garbage-First）在 Java 7 update 4 之后引入，是当今收集器技术发展的前沿成果之一。它要适应**不断扩大的内存和不断增加的处理器数量**，在进一步降低暂停时间的同时兼顾吞吐量。

官方给 G1 设定的目标是：**在延迟可控的情况下获得尽可能高的吞吐量**，所以它担当起"全功能收集器"的期望。

G1 在 JDK 7 正式启用（移除 Experimental 标识），**JDK 9 起成为默认收集器**，取代 CMS 和 Parallel + Parallel Old 组合，被 Oracle 称为**"全功能的垃圾收集器"**。

补一条今天的事实：**JDK 27 起 G1 在所有环境下都是默认**（JEP 523），包括单 CPU 和小内存机器——此前这类环境默认 Serial。G1 的"默认"地位从"服务端默认"扩展成了"无条件默认"。

## 名字的含义

G1 是并行回收器，它把堆内存分割为很多不相关的 Region（物理上不连续），用不同的 Region 表示 Eden、Survivor0、Survivor1、老年代等。

G1 有计划地避免在整个 Java 堆中进行全区域收集。它跟踪各个 Region 里**垃圾堆积的价值大小**（回收获得的空间与所需时间的经验值），在后台维护一个优先列表，**每次根据允许的收集时间，优先回收价值最大的 Region**。

侧重点在于回收垃圾最大量的区间，所以叫**垃圾优先**（Garbage First）。这个名字本身就是它的调度策略：**先收最划算的**。

G1 面向服务端应用，主要针对多核 CPU 和大容量内存的机器，以极高概率满足 GC 停顿时间目标，同时兼具高吞吐量。

## 优点

### 并行与并发

- **并行性**：回收期间可以有多个 GC 线程同时工作，有效利用多核。此时用户线程 STW。
- **并发性**：G1 拥有与应用程序交替执行的能力，部分工作可以和应用程序同时执行，所以一般不会在整个回收阶段完全阻塞应用。

### 分代但不连续

- 从分代上看，**G1 依然属于分代型收集器**，区分年轻代和老年代，年轻代依然有 Eden 和 Survivor。
- 但从堆结构上看，它**不要求整个 Eden、年轻代或老年代连续**，也不再坚持固定大小和固定数量。
- 它把堆分成若干 Region，这些 Region 中包含**逻辑上的**年轻代和老年代。

![传统分代：新生代和老年代各是一块连续内存](/imgs/jvm/gc-collectors/v2-ee929c8d39a0879133ae23522012d1c8_720w.jpg)

![G1：分代变成 Region 的逻辑归属，物理上散布在整个堆里](/imgs/jvm/gc-collectors/v2-ee6b1b90d4a00a693847c753cf0eee7e_720w.jpg)

两张图对比起来看，关键在于**"逻辑连续、物理分散"**。老年代不再是一整块，而是"一堆标着 O 的 Region"的集合。

和其他收集器不同，G1 **同时兼顾年轻代和老年代**，而其他收集器要么工作在年轻代、要么工作在老年代。

### 空间整合

- CMS 用"标记-清除"，有内存碎片，若干次 GC 后做一次碎片整理。
- G1 以 Region 为回收基本单位，**Region 之间是复制算法**，整体上可看作**标记-压缩**，两种算法都能避免碎片。

这种特性有利于程序长时间运行，分配大对象时不会因为找不到连续空间而提前触发下一次 GC。**堆越大，G1 的优势越明显**。

### 可预测的停顿模型（软实时）

这是 G1 相对 CMS 的另一大优势：除了追求低停顿，还能建立**可预测的停顿时间模型**，让使用者明确指定"在一个长度为 M 毫秒的时间片段内，消耗在 GC 上的时间不得超过 N 毫秒"。

- 由于分区，G1 可以只选部分 Region 回收，缩小回收范围，对全局停顿有较好的控制。
- 它跟踪各 Region 的垃圾价值，维护优先列表，**每次按允许的收集时间优先回收价值最大的 Region**，保证在有限时间内获得尽可能高的收集效率。
- 相比 CMS，G1 未必能做到 CMS 最好情况下的延停顿，但**最差情况要好很多**。

"可预测"和"更快"是两件事。CMS 的平均停顿可能更低，但偶尔会因为 Concurrent Mode Failure 掉到秒级；G1 的平均值不一定赢，但尾部更可控。**线上真正难受的是尾部。**

## 缺点

相较 CMS，G1 并不具备全方位压倒性优势。用户程序运行期间，G1 无论是为了收集产生的内存占用（Footprint）还是运行时的额外执行负载（Overload），都比 CMS 高。

经验上，小内存应用 CMS 大概率优于 G1，大内存应用 G1 发挥优势，**平衡点在 6–8GB 之间**。

不过这条经验今天只剩余参考价值：**CMS 已在 JDK 14 删除**（JEP 363），没有"选 CMS 还是 G1"这个选择了。小堆场景的对手变成了 Serial 和 Parallel。

## 参数与三步调优

| 参数 | 作用 | 默认 |
| --- | --- | --- |
| `-XX:+UseG1GC` | 指定使用 G1 | JDK 9 起默认 |
| `-XX:G1HeapRegionSize` | 每个 Region 大小，2 的幂，1–32MB | 堆的 1/2000，约 2048 个 Region |
| `-XX:MaxGCPauseMillis` | 期望的最大 GC 停顿 | 200ms（尽力实现，不保证） |
| `-XX:ParallelGCThreads` | STW 工作线程数 | 与 CPU 数相关，上限 8 左右 |
| `-XX:ConcGCThreads` | 并发标记线程数 | 约为 ParallelGCThreads 的 1/4 |
| `-XX:InitiatingHeapOccupancyPercent` | 触发并发 GC 周期的堆占用率阈值 | 45，且 `G1UseAdaptiveIHOP` 开启时会自适应 |

G1 的设计原则就是简化调优，**三步**即可：

1. 开启 G1。
2. 设置堆的最大内存（`-Xmx`）。
3. 设置最大停顿时间（`-XX:MaxGCPauseMillis`）。

G1 提供三种回收模式：**YoungGC、Mixed GC、Full GC**，在不同条件下触发。

## 适用场景

面向服务端，针对大内存、多处理器的机器。普通大小的堆里表现并不惊喜。

最主要的应用是需要低 GC 延迟并具有大堆的场景：堆约 **6GB 或更大**时，可预测的暂停时间可以低于 0.5 秒（G1 通过每次只清理一部分 Region 的增量式清理来保证停顿不会过长）。

下面这些情况，G1 可能比 CMS 更好：

- 超过 **50%** 的 Java 堆被活动数据占用；
- 对象分配频率或年代提升频率变化很大；
- GC 停顿时间过长（长于 0.5–1 秒）。

HotSpot 的其他收集器用内置 JVM 线程执行 GC 多线程操作，而 **G1 可以让应用线程承担后台 GC 工作**：当 JVM 的 GC 线程处理速度慢时，系统会调用应用线程帮助加速回收。代价是这些线程本来该干的活被挤占。

## Region：化整为零

G1 把整个 Java 堆划分成约 **2048 个**大小相同的独立 Region，每个 Region 大小根据堆实际大小而定，控制在 **1MB 到 32MB** 之间，且为 2 的幂（1、2、4、8、16、32MB），可通过 `-XX:G1HeapRegionSize` 设定。**所有 Region 大小相同，且在 JVM 生命周期内不会改变。**

虽然保留新生代和老年代的概念，但两者不再是物理隔离的，都是一部分 Region（不需要连续）的集合，通过动态分配实现逻辑上的连续。

![Region 布局：E/Eden、S/Survivor、O/Old、H/Humongous，空白是未使用](/imgs/jvm/gc-collectors/v2-aadf711570ed83f97328da1593453180_720w.jpg)

一个 Region 可能属于 Eden、Survivor 或 Old，但**一个 Region 只可能属于一个角色**。

G1 还增加了一种新的内存区域：**Humongous**（图中的 H），主要用于存放大对象。原稿这里写的阈值是"超过 1.5 个 Region"，实际的判定规则更严格：**对象大小不小于 Region 的一半（RegionSize / 2）就算 humongous**——0.5 个 Region 起就要单独占 H 区。

设置 H 区的原因：堆中的大对象默认直接分配到老年代，**如果它是一个短期存在的大对象，就会对收集器造成负面影响**。为了解决这个问题，G1 划分 H 区专门存放大对象。如果一个 H 区装不下，G1 会寻找连续的 H 区来存储；为了找到连续 H 区，有时不得不启动 Full GC。G1 的大多数行为都把 H 区当作老年代的一部分看待。

H 区是 G1 特有的一个容易踩坑的点。本机用一个 64MB 堆分配 1MB 数组，日志立刻出现：

<div class="run-result">
<p>运行结果</p>
<pre><code>[0.034s][info][gc] GC(0) Pause Young (Concurrent Start) (G1 Humongous Allocation) 29M-&gt;26M(64M) 0.601ms</code></pre>
</div>

`G1 Humongous Allocation` 就是"这些 1MB 对象在 64MB 堆里已经是 humongous"的证据。`-Xmx64m` 时 `G1HeapRegionSize` 实测取到下限 **1MB**，1MB 的数组正好等于一个 Region，远超"一半"的阈值，所以每次分配都直接进 H 区。**堆越小、Region 越小，普通对象越容易变成 humongous**，这是小堆跑 G1 性能不佳的一个具体原因。

每个 Region 都通过**指针碰撞**来分配空间：

![Region 内部用指针碰撞分配，已用和未用各在一端](/imgs/jvm/gc-collectors/v2-deee6742d44562d5db29fcda3e3a0d45_720w-1605448865864.jpg)

## 回收过程

G1 的回收主要包括三个环节（必要时还有第四步 Full GC）：

- **年轻代 GC**（Young GC）
- **老年代并发标记**（Concurrent Marking）
- **混合回收**（Mixed GC）
- 如果需要，**单线程、独占式、高强度的 Full GC** 仍然存在，作为评估失败时的保护机制。

![G1 的回收循环：Young GC → 并发标记 → Mixed GC，顺时针推进](/imgs/jvm/gc-collectors/ch17-g1-gc-phases.jpg)

顺时针：Young GC → Young GC + Concurrent Mark → Mixed GC。

应用分配内存，**当年轻代 Eden 用尽时开始年轻代回收**。G1 的年轻代收集阶段是**并行**的**独占式**收集：暂停所有应用线程，启动多线程回收，然后**从年轻代 Region 移动存活对象到 Survivor 或老年代，也可能两个都涉及**。

当堆内存使用达到一定值（默认 45%）时，开始老年代并发标记。这个 45% 是 `-XX:InitiatingHeapOccupancyPercent`，但 JDK 9 起 `G1UseAdaptiveIHOP` 默认为 true——**45% 只是起点，G1 会根据历史回收数据自己调整触发时机**，固定写死的阈值只在关掉自适应时才生效。标记完成马上开始混合回收。混合回收期，G1 从老年代 Region 移动存活对象到空闲 Region，这些空闲 Region 随之成为老年代的一部分。

和年轻代不同，**G1 的老年代回收不需要整个老年代被回收，一次只扫描/回收一小部分老年代 Region**，并且这部分 Region 和年轻代一起被回收。

原稿给过一个具体例子：Web 服务器，最大堆 4G，每分钟 1500 请求，每 45 秒新分配约 2G 内存。G1 每 45 秒做一次年轻代回收，每 31 小时整个堆使用率达到 45%，开始老年代并发标记，标记完成后开始四到五次混合回收。

## RSet：为什么不必扫全堆

一个 Region 不可能是孤立的：一个 Region 中的对象可能被其他任意 Region 的对象引用。判断对象存活时，是否需要扫描整个 Java 堆才能保证准确？

其他分代收集器也有这个问题（G1 更突出）：回收新生代时也不得不同时扫描老年代？这样会降低 Minor GC 的效率。

**解决方法：Remembered Set（记忆集）。**

每个 Region 都有一个对应的 RSet。每次 Reference 类型数据写操作时，都会产生一个 **Write Barrier** 暂时中断操作，然后检查将要写入的引用指向的对象是否和该 Reference 类型数据在不同的 Region（其他收集器：检查老年代对象是否引用了新生代对象）。如果不同，通过 **CardTable** 把相关引用信息记录到引用指向对象所在 Region 的 RSet 中。GC 时，在 GC Roots 的枚举范围加入 RSet，就能保证既不全局扫描、也不遗漏。

![RSet：Region 之间用记忆集记录跨区引用，回收时只扫这些入口](/imgs/jvm/gc-collectors/v2-def90479e7131e20c03088174d2170fa_720w.jpg)

RSet 是 G1 内存占用高于 CMS 的一个直接原因：**每个 Region 都要维护一张表**，堆越大、跨区引用越多，这张表越大。这也是 JDK 后期持续优化 RSet 存储（粗化、稀疏/细粒度切换）的原因。

## 年轻代 GC 的五个阶段

![年轻代 GC 的回收集：Eden 与 Survivor 的全部 Region](/imgs/jvm/gc-collectors/v2-27dd2fc8afa6d90da097d1ca0c1c19ca_720w.jpg)

首先 G1 停止应用执行（STW），创建**回收集（Collection Set）**——需要被回收的内存分段集合。年轻代回收的回收集包含年轻代 Eden 和 Survivor 的所有内存分段。

然后：

1. **扫描根**：根指 static 变量指向的对象、正在执行的方法调用链上的局部变量等。根引用连同 RSet 记录的外部引用，作为扫描存活对象的入口。
2. **更新 RSet**：处理 Dirty Card Queue 中的 Card，更新 RSet。完成后 RSet 能准确反映老年代对所在分段中对象的引用。

   > 对 `object.field = object` 这类赋值，JVM 会在之前和之后执行特殊操作，在 Dirty Card Queue 中入队一个保存了引用信息的 Card。年轻代回收时处理队列里所有 Card 来更新 RSet。为什么不在赋值处直接更新？因为 RSet 处理需要线程同步，开销很大，用队列性能好得多。

3. **处理 RSet**：识别被老年代对象指向的 Eden 对象，这些对象被认为是存活的。
4. **复制对象**：遍历对象树，Eden 中存活对象复制到 Survivor 的空闲分段；Survivor 中存活对象若年龄未达阈值则年龄加 1，达到阈值复制到 Old 的空闲分段。如果 Survivor 空间不够，Eden 的部分数据直接晋升老年代。
5. **处理引用**：处理 Soft、Weak、Phantom、Final、JNI Weak 等引用。最终 Eden 为空，GC 停止，目标内存中的对象连续存储、没有碎片。

## 并发标记（针对老年代）

1. **初始标记**：标记从根节点直接可达的对象。**STW**，并且会触发一次年轻代 GC。
2. **根区域扫描**：扫描 Survivor 区直接可达的老年代 Region 对象并标记。必须在 Young GC 之前完成。
3. **并发标记**：在整个堆中并发标记（与应用并发执行），可能被 Young GC 中断。**若发现某 Region 中所有对象都是垃圾，该 Region 会被立即回收**。同时计算每个 Region 的对象活性（存活对象比例）。
4. **再次标记**：修正标记结果。**STW**。G1 采用比 CMS 更快的初始快照算法 **SATB**（Snapshot-At-The-Beginning）。
5. **独占清理**：计算各 Region 的存活对象和 GC 回收比例并排序，识别可以混合回收的 Region。**STW**。这个阶段并不实际做收集。
6. **并发清理**：识别并清理完全空闲的 Region。

SATB 是 G1 处理"浮动垃圾"的方式：**在标记开始时给整个堆拍一张逻辑快照，之后新产生的对象一律视为活的**。这样标记结果一定保守（可能多留垃圾），但绝不会漏标，也就不需要像 CMS 那样在重新标记时反复扫描。

## 混合回收

当越来越多对象晋升到老年代，为避免堆耗尽，虚拟机会触发 **Mixed GC**。它**不是 Old GC**：除了回收整个 Young Region，还会回收**一部分** Old Region（而不是全部）。可以选择哪些 Old Region 收集，从而控制耗时。**Mixed GC 也不是 Full GC。**

![混合回收：回收集包含全部年轻代 Region + 一部分老年代 Region](/imgs/jvm/gc-collectors/v2-1cd0d85c412ce014f866022e3a12b44a_720w.jpg)

并发标记结束后，老年代中 100% 是垃圾的 Region 已被回收，部分为垃圾的 Region 被计算出来。默认情况下这些老年代 Region 会分 **8 次**回收（`-XX:G1MixedGCCountTarget`）。

混合回收的回收集包括：**八分之一的老年代 Region + Eden Region + Survivor Region**。算法和年轻代回收完全一样，只是回收集多了老年代部分。

因为要分 8 次，G1 会**优先回收垃圾多的 Region**：垃圾占比越高越先回收。有一个阈值决定 Region 是否被回收：`-XX:G1MixedGCLiveThresholdPercent`，默认 **85%**——垃圾占 Region 的比例要达到 85% 才会被回收。垃圾占比太低意味着存活对象占比高，复制时花费更多时间。

这个默认值变过：原稿写的是 **65%**，JDK 12 起上调到 85%，并且参数被标记为 experimental（要用 `-XX:+UnlockExperimentalVMOptions` 才打印得出来）。本机 JDK 17 实测：

<div class="run-result">
<p>运行结果</p>
<pre><code>uintx G1MixedGCLiveThresholdPercent = 85 {experimental} {default}
uintx G1HeapWastePercent             =  5 {product}      {default}
uintx G1MixedGCCountTarget           =  8 {product}      {default}</code></pre>
</div>

混合回收不一定要进行 8 次。`-XX:G1HeapWastePercent` 默认 **5%**（原稿写的是 10%，同样在 JDK 12 前后下调），意思是允许整个堆有 5% 的空间被浪费：如果发现可回收垃圾占堆比例低于 5%，就不再混合回收——因为 GC 会花很多时间但回收到的内存很少。

## Full GC

G1 的初衷是避免 Full GC。但如果上述方式不能正常工作，G1 会**停止应用执行**，使用**单线程**的内存回收算法，性能非常差，停顿很长。

两个触发原因：

- **Evacuation 时没有足够的 To-Space 存放晋升对象**；
- **并发处理过程完成之前空间耗尽**。

一旦发生 Full GC 就需要调整，最常见的是增大内存。JDK 10 之后 G1 的 Full GC 已经并行化，最坏情况比早期好很多，但它仍然是"失败路径"，不该出现在正常运行的日志里。

## 优化建议

**年轻代大小**：

- 避免使用 `-Xmn` 或 `-XX:NewRatio` 显式设置年轻代大小。
- 固定年轻代大小会覆盖暂停时间目标——G1 靠调整年轻代 Region 数量来达成停顿目标，固定住就失去了这个手段。

**暂停时间目标别太严苛**：

- G1 的吞吐量目标是 90% 的应用时间和 10% 的 GC 时间。
- 评估吞吐量时，暂停目标不要太严苛。目标过严表示你愿意承受更多 GC 开销，而这些会直接影响吞吐量。

## 怎么选

![七款收集器的分类、算法、特点与适用场景总表](/imgs/jvm/gc-collectors/v2-aff21684fbefef218ac1492f6f4daac6_720w.jpg)

![JDK 7/8 时代所有收集器与组合关系](/imgs/jvm/gc-collectors/image-20240111144735395.png)

GC 发展阶段可以概括成：**Serial → Parallel（并行）→ CMS（并发）→ G1 → ZGC**。

选择建议（原稿的版本）：

- 优先调整堆大小，让 JVM 自适应完成。
- 内存小于 100M，用串行收集器。
- 单核、单机、无停顿要求，用串行。
- 多 CPU、要高吞吐、允许停顿超过 1 秒，用并行或让 JVM 自己选。
- 多 CPU、追求低停顿、需快速响应（延迟不超过 1 秒的互联网应用），用并发收集器。
- 官方推荐 G1；互联网项目基本都用 G1。

这些建议要按版本修正：

| 原建议 | 今天 |
| --- | --- |
| 内存小于 100M 用串行 | JDK 27 起所有环境默认 G1（JEP 523），要串行需显式指定 |
| 低停顿用并发收集器（指 CMS） | CMS 已在 JDK 14 删除，低延迟选 G1 或 ZGC |
| 互联网项目基本用 G1 | JDK 21 起分代 ZGC 可用于大堆低延迟场景，JDK 25 上两者都成熟 |

最后要明确一个观点：**没有最好的收集器，更没有万能的收集器。调优永远是针对特定场景、特定需求，不存在一劳永逸的收集器。**

## 新发展

### Shenandoah

Shenandoah 是 OpenJDK 12 引入的低停顿收集器（JEP 189，JDK 15 转正 JEP 379）。

**它无疑是众多 GC 中最孤独的一个**：第一款不由 Oracle 团队领导开发的 HotSpot 收集器，不可避免受到官方排挤——号称 OpenJDK 和 OracleJDK 没有区别的 Oracle 公司，仍拒绝在 OracleJDK 12 中支持它。

它源于 Red Hat 的 Pauseless GC 研究项目，2014 年贡献给 OpenJDK。Red Hat 团队宣称：**Shenandoah 的暂停时间与堆大小无关**，无论堆是 200MB 还是 200GB，99.9% 的目标都可以把停顿限制在十毫秒以内。实际性能取决于堆大小和工作负载。

![Shenandoah 团队 2016 年的测试数据：200GB 维基百科数据 ES 索引](/imgs/jvm/gc-collectors/v2-c71c71052b596ca0a29cccb9dec78454_720w.jpg)

结果是分裂的：**停顿时间确实有了质的飞跃，但也未实现十毫秒以内的目标；吞吐量明显下降，总运行时间是所有测试收集器里最长的。**

- 强项：低延迟时间。
- 弱项：高运行负担下的吞吐量下降。

还有一条平台限制值得实测确认：

<div class="run-result">
<p>运行结果</p>
<pre><code>$ java -XX:+UseShenandoahGC -version
Error occurred during initialization of VM
Option -XX:+UseShenandoahGC not supported</code></pre>
</div>

Windows 上的 HotSpot 不支持 Shenandoah（它主要在 Linux x64/aarch64 上提供）。**看到"某收集器性能更好"的文章，先确认它在你的平台上是否存在。**

### ZGC

ZGC 与 Shenandoah 目标高度相似：**在尽可能对吞吐量影响不大的前提下，实现任意堆大小下都把停顿限制在十毫秒以内。**

《深入理解 Java 虚拟机》的定义是：ZGC 是一款基于 Region 内存布局的、使用了读屏障、染色指针和内存多重映射等技术实现**可并发的标记-压缩算法**、以低延迟为首要目标的收集器。

工作过程四个阶段：**并发标记 → 并发预备重分配 → 并发重分配 → 并发重映射**。几乎在所有地方并发执行，只有初始标记是 STW 的，所以停顿时间几乎都耗在初始标记上，实际时间非常少。

![ZGC 与 Parallel、G1 的吞吐对比：ZGC 在延迟约束下的吞吐更高](/imgs/jvm/gc-collectors/v2-8062ccfe5a2138ee5716f7b747ac81cc_720w.jpg)

![停顿时间对比：ZGC 的平均、95%、99%、99.9% 与最大停顿都在毫秒级](/imgs/jvm/gc-collectors/v2-16b895d3ed9971635a1963bc1e88f6c2_720w.jpg)

在停顿时间测试上，ZGC 把 Parallel、G1 拉开了**两个数量级**的差距：无论平均、95%、99%、99.9% 还是最大停顿，都能控制在 10 毫秒以内。

![ZGC 的另一组对比数据](/imgs/jvm/gc-collectors/v2-a34162ab2a433e6b1135fee53f4390cd_720w.jpg)

原稿写作时 ZGC 还是实验状态，几条事实已经变了：

| 原稿说法 | 今天 |
| --- | --- |
| "（暂时）不设分代" | JDK 21 引入分代 ZGC（JEP 439），JDK 23 分代成为默认（JEP 474），JDK 24 移除非分代模式（JEP 490） |
| `-XX:+UnlockExperimentalVMOptions -XX:+UseZGC` | JDK 15 转正（JEP 377），只用 `-XX:+UseZGC` |
| 仅 Linux 支持 | JDK 14 起支持 macOS 和 Windows（JEP 364/365） |

本机 JDK 17 实测 ZGC 的日志形态：

<div class="run-result">
<p>运行结果</p>
<pre><code>[0.013s][info][gc] Using The Z Garbage Collector
[0.078s][info][gc] Allocation Stall (main) 5.881ms
[0.081s][info][gc] GC(0) Garbage Collection (Allocation Stall) 256M(100%)-&gt;74M(29%)</code></pre>
</div>

注意这里没有 `Pause Young` 那样的行，出现的是 **Allocation Stall**：在极端分配压力下（256MB 堆、连续申请 1MB 数组），分配线程等空闲页等了 5–10ms。这**不是 GC 停顿**，是"回收速度跟不上分配速度"时的分配阻塞。正常负载下 ZGC 的停顿在亚毫秒级，这条日志恰好说明了极端场景下时间花在哪里。

**ZGC 是今天服务端、大内存、低延迟应用的首选之一。**

### Epsilon

Epsilon（JEP 318）是 "No-Op" 回收器：只分配、不回收。它的用途不是跑业务，而是**测量**——把 GC 从性能数据里剔除，用于性能测试、短命任务和极端低延迟场景。

实测最能说明它的性格（`-Xmx128m`，连续分配）：

<div class="run-result">
<p>运行结果</p>
<pre><code>[0.050s][info][gc] Heap: 128M reserved, 128M (100.00%) committed, 111M (87.42%) used
[0.052s][info][gc] Heap: 128M reserved, 128M (100.00%) committed, 125M (98.36%) used
Terminating due to java.lang.OutOfMemoryError: Java heap space</code></pre>
</div>

堆一路涨到 98%，然后**直接终止**。没有一次回收尝试，也没有 Full GC。这就是"无操作"的字面含义。

Epsilon 在 JDK 17 上仍需 `-XX:+UnlockExperimentalVMOptions`，且不适合任何会长期运行、会持续分配的服务。

### AliGC 与 Zing

![AliGC：阿里 JVM 团队基于 G1、面向大堆场景的收集器对比](/imgs/jvm/gc-collectors/v2-011828c332b01810ee6bc17317860de7_720w.jpg)

AliGC 是阿里巴巴 JVM 团队基于 G1 算法、面向大堆（Large Heap）场景的实现。

其他厂商也提供了各种别具一格的 GC，例如比较有名的低延迟 GC——**Zing**（Azul 的 C4 算法，通过读屏障和自愈实现无停顿）。它们不在 OpenJDK 主线里，但值得知道"JVM 的回收策略不是只有这一套"。

## 结论

- G1 的基本单位是 Region（约 2048 个，1–32MB，2 的幂），分代变成逻辑归属。
- 名字来自调度策略：每次按允许的停顿时间，优先回收垃圾最多的 Region。
- RSet 用写屏障 + CardTable 记录跨区引用，避免回收时扫全堆；代价是内存占用。
- 年轻代 GC 五阶段：扫描根 → 更新 RSet → 处理 RSet → 复制对象 → 处理引用。
- 并发标记用 SATB 拍快照，只对快照负责，所以可能多留垃圾但不会漏标。
- 混合回收不是 Full GC：回收集 = 全部年轻代 + 八分之一老年代，按 65% 存活阈值和 10% 浪费阈值筛选。
- 别用 `-Xmn` 固定年轻代；暂停目标别设得太严，否则吞吐量会掉。
- Shenandoah 与 ZGC 都追求"停顿与堆大小无关"，前者吞吐代价更大，后者今天已有分代模式。
- Epsilon 不回收，只用于测量；它让你亲眼看到"没有 GC 会发生什么"。
- JDK 27 起 G1 在所有环境下都是默认，"小堆用串行"的老建议需要显式指定参数才成立。
