---
title: 堆：分代、分配过程与 TLAB
section: 运行时数据区
order: 18
description: 一个进程一个堆、Eden 到 Survivor 的复制与晋升、四种 GC 的边界，以及逃逸分析到底改了什么。
published: false
---

堆是唯一一块“按需长大”的运行时区域，也是绝大多数内存问题的现场。它的设计围绕一个经验观察：**绝大多数对象活不过一次年轻代回收**。分代、TLAB、晋升规则，都是从这个观察推出来的工程取舍。

本文基于 **JDK 25 LTS** 的 HotSpot，默认收集器 G1。GC 日志、OOM 输出与参数默认值取自本机 `java 17.0.17`；G1 自 JDK 9 起为默认，JDK 25 未变。

## 一个 JVM 进程只有一个堆

堆在线程之间共享，一个 JVM 实例只有一份。这不是实现细节，是规范要求：所有线程创建的对象都进同一个堆，否则跨线程传递引用就没有统一地址空间。

![堆：一个 JVM 实例对应一个堆，所有线程共享](/imgs/jvm/heap/image-20200521204935802-1676176341424-4.png)

![堆在运行时数据区中的位置](/imgs/jvm/heap/image-20221012160652664-1676176341424-5.png)

![类的实例和数组都分配在堆上](/imgs/jvm/heap/image-20230716191558611.png)

跑两个进程、给不同的堆大小，就能看到它们各自独立：

```java
public class HeapSpaceInitial {
    public static void main(String[] args) {
        long initial = Runtime.getRuntime().totalMemory() / 1024 / 1024;
        long max = Runtime.getRuntime().maxMemory() / 1024 / 1024;
        System.out.println("-Xms : " + initial + "M");
        System.out.println("-Xmx : " + max + "M");
    }
}
```

<div class="run-result">
<p>运行结果</p>
<pre><code>$ java -Xms100m -Xmx100m HeapSpaceInitial
-Xms : 100M
-Xmx : 100M

$ java -Xms600m -Xmx600m HeapSpaceInitial
-Xms : 600M
-Xmx : 600M</code></pre>
</div>

两个进程各拿到自己那份，互不影响。把 `-Xmx` 设成同一个值也仍然各占一份——**堆是进程级的，不是机器级的**。

用 `jps` 加 `jstat` 能同时看到两个进程各自的堆，谁也看不见谁的：

![两个 JVM 进程各自维护一份堆](/imgs/jvm/heap/image-20200521210857075.png)

![进程 A 的堆容量只属于进程 A](/imgs/jvm/heap/image-20200521211044576.png)

![进程 B 的堆容量与 A 无关](/imgs/jvm/heap/image-20200521211301768.png)

![改一个进程的启动参数，另一个进程的数字不动](/imgs/jvm/heap/image-20200521211434741.png)

![同一个类在两个进程里是两份独立的对象](/imgs/jvm/heap/image-20200521211450734.png)

![静态变量在两个进程里各有一份](/imgs/jvm/heap/image-20200521211641297.png)

代码里同一个静态变量在两个进程打印出不同的值，是最直观的证据：

![同一个类的静态字段在两个进程中互不干扰](/imgs/jvm/heap/image-20230716193354121.png)

![进程 1 的输出](/imgs/jvm/heap/image-20230716193240528.png)

![进程 2 的输出](/imgs/jvm/heap/image-20230716193303002.png)

共享带来的第一个问题是分配竞争：每 `new` 一个对象都要划一块空间，多线程同时划就要同步。这是 TLAB 存在的理由，后面单独讲。

## 堆的内存细分

分代收集理论把堆切成几块。JDK 7 和 JDK 8 的画法不同，差别就在“永久代”换成了“元空间”：

![堆内存细分：新生代、老年代，以及方法区在 JDK 8 之后的去向](/imgs/jvm/heap/image-20230716194547753.png)

![JDK 8 的划分：方法区移到本地内存，成为元空间](/imgs/jvm/heap/image-20230716194600193.png)

| 版本 | 堆内逻辑划分 |
| --- | --- |
| JDK 7 及以前 | 新生区（Eden + Survivor）+ 养老区 + **永久区** |
| JDK 8 及以后 | 新生区（Eden + Survivor）+ 养老区 + **元空间**（不在堆内） |

术语先约定清楚，避免读资料时被不同叫法绕住：

- 新生区 = 新生代 = 年轻代（Young Generation）
- 养老区 = 老年区 = 老年代（Old / Tenure Generation）
- 永久区 = 永久代（PermGen，JDK 8 已移除）

**元空间不是堆的一部分**，它在本机内存里。所以“堆 = 新生代 + 老年代”这句话在 JDK 8 之后是准确的，永久代只是历史上曾经把方法区塞进堆的做法。

这一点可以直接测：JDK 8 上把 `-XX:MetaspaceSize` 设小、不断生成类，报错是 `OutOfMemoryError: Metaspace`，而堆的占用并不高：

![元空间与永久代的存在性测试：方法区不在堆里](/imgs/jvm/heap/image-20200522104339437.png)

![元空间报错时堆仍然有余量](/imgs/jvm/heap/image-20200522104355423.png)

![JDK 8 已移除 -XX:MaxPermSize，只剩元空间参数](/imgs/jvm/heap/image-20200522104431145.png)

![元空间占用打在 GC 日志里的样子](/imgs/jvm/heap/image-20200522105047702.png)

![永久代参数在 JDK 8 上只是被忽略并给出警告](/imgs/jvm/heap/image-20200522105032253.png)

新生代内部再分三块：

```text
┌─────────────── 新生代（占堆 1/3）───────────────┐
│  Eden (8/10)  │ Survivor0 (1/10) │ Survivor1 (1/10) │
└───────────────────────────────────────────────┘
┌──────────────── 老年代（占堆 2/3）────────────────┐
└───────────────────────────────────────────────┘
```

## 设置堆大小

```bash
-Xms256m -Xmx256m        # 常用写法
-XX:InitialHeapSize=256m -XX:MaxHeapSize=256m   # 等价写法
```

- `-Xms`：初始内存，对应 `-XX:InitialHeapSize`。
- `-Xmx`：最大内存，对应 `-XX:MaxHeapSize`，超过就抛 `OutOfMemoryError`。

默认值与物理内存挂钩：

| 参数 | 默认值 | 本机（32GB 内存）实测 |
| --- | --- | --- |
| 初始堆 | 物理内存 / 64 | 512M |
| 最大堆 | 物理内存 / 4 | 约 8G |

不给参数时的默认值就这么算出来的：

![不指定 -Xms/-Xmx 时的默认堆大小](/imgs/jvm/heap/image-20200522110538926.png)

![-Xms 与 -Xmx 等值时，初始就是最大](/imgs/jvm/heap/image-20200522110608829.png)

![-Xms 大于 -Xmx 会被拒绝启动](/imgs/jvm/heap/image-20200522111639767.png)

![只给 -Xmx 时 -Xms 取默认值](/imgs/jvm/heap/image-20200522111714150.png)

![打印各代容量，确认参数真的生效](/imgs/jvm/heap/image-20200522112319886.png)

![Runtime 拿到的 totalMemory 与 maxMemory](/imgs/jvm/heap/image-20200724215634537.png)

![不同参数下两个数字的对应关系](/imgs/jvm/heap/image-20200724215741554.png)

生产上通常把 `-Xms` 和 `-Xmx` 设成相等。原因是扩容本身有代价：堆要重新向操作系统申请内存、重新划分 region，运行期的抖动会体现在停顿上。固定大小能让 GC 的节奏稳定。

**为什么显示值和设置值有时不一致？** 在 G1 下 `Runtime.totalMemory()` 就是堆容量，实测 100M 就是 100M；但在 Parallel 等收集器下，`totalMemory` 不算未使用的那块 Survivor，所以 `-Xms100m` 可能显示 96M 左右。这不是参数没生效，是统计口径。

堆耗尽：

```java
List<long[]> list = new ArrayList<>();
while (true) list.add(new long[1024 * 128]);   // 每个 1MB
```

<div class="run-result">
<p>运行结果</p>
<pre><code>-Xms32m -Xmx32m  -&gt;  chunks=15 -&gt; Java heap space</code></pre>
</div>

32MB 的堆塞进 15 个 1MB 数组就满了，差的那些是 region 预留、数组对象头和正在回收的区域。

![堆耗尽：OutOfMemoryError: Java heap space](/imgs/jvm/heap/image-20200724223232486.png)

## 新生代与老年代的比例

两个参数控制比例，本机默认值：

<div class="run-result">
<p>运行结果</p>
<pre><code>NewRatio              = 2
SurvivorRatio         = 8</code></pre>
</div>

所以默认是 **Eden : S0 : S1 = 8 : 1 : 1**。`-XX:NewRatio=4` 表示新生代占 1/5、老年代占 4/5，适合生命周期长的对象偏多的应用。

![新生代与老年代按 NewRatio 划分](/imgs/jvm/heap/image-20230716194631714.png)

![默认参数下各代的实际容量](/imgs/jvm/heap/image-20230716195501770.png)

调 `NewRatio` 看变化：

![NewRatio 与 SurvivorRatio 的默认值](/imgs/jvm/heap/image-20200724224809215.png)

![改成 -XX:NewRatio=4 之后的比例](/imgs/jvm/heap/image-20200724225159287.png)

![显式指定 -Xmn 直接定下新生代大小](/imgs/jvm/heap/image-20200724230112166.png)

![-Xmn 与 NewRatio 同时出现时以 -Xmn 为准](/imgs/jvm/heap/image-20200724230449465.png)

![SurvivorRatio 改变 Eden 与单个 Survivor 的比值](/imgs/jvm/heap/image-20200724230624256.png)

![用 jstat 核对各区的实际占比](/imgs/jvm/heap/image-20230716195818595.png)

`-Xmn` 可以直接指定新生代大小。它和 `NewRatio` 同时设置时以 `-Xmn` 为准，但一般不推荐——新生代大小的推导交给收集器更稳。

有个流传很广的说法：“默认是 8:1:1，但实际看到的是 6:1:1”。原因是 `-XX:+UseAdaptiveSizePolicy`（本机实测默认 `true`）会根据运行情况调整 Survivor 的大小。想看严格的 8:1:1，可以关掉自适应：

```bash
java -XX:-UseAdaptiveSizePolicy -XX:SurvivorRatio=8 ...
```

但在 G1 下这些比例只是**软目标**：G1 把堆切成大小相等的 region（本机 `Heap Region Size: 1M`），年轻代由一组 region 动态组成，Eden 和 Survivor 的边界每次 GC 后都可能变。`NewRatio`、`SurvivorRatio` 主要影响初始划分，不是硬约束；Parallel 下它们才是精确的。

## 对象分配过程

把一个对象的经历按 GC 次数拆开：

1. `new` 出来的对象先放 **Eden**。Eden 有大小限制。
2. Eden 满 → 触发 **Minor GC**（也叫 Young GC）。Eden 里没人引用的对象被销毁，还活着的被复制到 **S0**，年龄设为 1。
3. Eden 再次满 → 再触发 Minor GC。这次回收 **Eden + S0**，活着的对象复制到 **S1**，年龄 +1。
4. 下一次回收 **Eden + S1**，活着的复制回 **S0**，年龄再 +1。
5. 年龄到 `MaxTenuringThreshold`（默认 15）→ 晋升到**老年代**。

两块 Survivor 总是一块在用、一块空着：

```text
第 1 次 GC: Eden ──存活──▶ S0        S1 空
第 2 次 GC: Eden + S0 ──存活──▶ S1   S0 空
第 3 次 GC: Eden + S1 ──存活──▶ S0   S1 空
```

这就是“复制之后有交换，谁空谁是 To”。From 和 To 不是固定区域，是角色：这次的空区是 To，下次它就变成 From。

把三轮复制画出来：

![新一轮对象先落在 Eden](/imgs/jvm/heap/image-20230716200016406.png)

![第一次 Minor GC：Eden 的存活对象复制进 S0，年龄置 1](/imgs/jvm/heap/image-20230716200035600.png)

![第二次 Minor GC：Eden 与 S0 的存活对象复制进 S1，年龄加 1](/imgs/jvm/heap/image-20230716200056549.png)

用代码跑一遍，每一轮的对象数和年龄分布都能对上：

![对象分配过程的代码演示](/imgs/jvm/heap/v2-fd2eb7b9e758f6378743c8a275d12ac4_b.jpg)

**Survivor 满了会怎样？** 不会单独触发 GC。Eden 满时才会触发，那时 Eden 和当前 From 一起回收。但如果复制时 To 区放不下，对象会被直接送进老年代——这就是“特殊情况”的来源。打个比方：正常晋升是新兵 → 班长 → 排长，但贡献特别大的可以直接从新兵跳到排长。

![对象分配的特殊情况：To 区放不下就直接进老年代](/imgs/jvm/heap/image-20230716201644804.png)

![一次完整的分配与晋升过程（动图）](/imgs/jvm/heap/jvm1.gif)

![特殊情况下的日志：晋升年龄不到，但对象已在老年代](/imgs/jvm/heap/image-20200724234820670.png)

新生代用复制算法而不是标记-清除，目的是**减少内存碎片**：复制之后存活对象紧凑排列，分配时指针碰撞即可，不需要空闲列表。

## Minor GC、Major GC、Mixed GC、Full GC

这几个词经常被混用，实际按“回收哪些区域”区分：

| 类型 | 回收范围 | 触发条件 | 特点 |
| --- | --- | --- | --- |
| Minor GC / Young GC | 新生代 | Eden 满 | 频繁、快、有 STW |
| Major GC / Old GC | 老年代 | 老年代空间不足 | 慢，通常伴随至少一次 Minor GC |
| Mixed GC | 整个新生代 + 部分老年代 | G1 特有 | 按回收收益挑选 region |
| Full GC | 整堆 + 方法区 | 见下 | 最慢，调优要尽量避免 |

两条要注意：

- **Major GC 和 Full GC 经常被混用**。严格说 Major 只收老年代（目前只有 CMS 有单独的老年代收集行为），Full 是整堆。看到日志里写 `Major` 要先确认收集器。
- **只有 G1 有 Mixed GC**。它在并发标记之后，挑选回收价值高的老年代 region 一起收，避免每次都做整堆回收。

Full GC 的触发情况：

- 调用 `System.gc()`（建议执行，不保证）。
- 老年代空间不足。
- 方法区（元空间）空间不足。
- Minor GC 后进入老年代的平均大小大于老年代可用内存。
- Eden + From 复制到 To 时对象大于 To 可用空间，转存老年代但老年代也放不下。

**OOM 之前一定发生过 Full GC**——只有整堆收完仍然放不下，才会抛出 `OutOfMemoryError: Java heap space`。所以看到 OOM，日志里往前翻一定能找到 Full GC 记录。

Major GC 和 Full GC 的 STW 时间通常是 Minor GC 的 10 倍以上，这也是“尽量减少 Full GC”的原因。

![Minor GC 的触发条件与回收范围](/imgs/jvm/heap/image-20200725095755803.png)

一次真实的年轻代回收（256MB 堆，64 个 100KB 数组被长期持有，同时不断产生 8KB 短命对象）：

<div class="run-result">
<p>运行结果</p>
<pre><code>-Xms256m -Xmx256m -Xlog:gc
[0.038s][info][gc] GC(0) Pause Young (Normal) (G1 Evacuation Pause) 23M-&gt;7M(256M) 1.265ms
[0.046s][info][gc] GC(1) Pause Young (Normal) (G1 Evacuation Pause) 36M-&gt;7M(256M) 0.655ms
[0.067s][info][gc] GC(2) Pause Young (Normal) (G1 Evacuation Pause) 159M-&gt;7M(256M) 0.466ms
[0.076s][info][gc] GC(3) Pause Young (Normal) (G1 Evacuation Pause) 159M-&gt;7M(256M) 0.292ms</code></pre>
</div>

`159M->7M` 读作：回收前堆占用 159M，回收后 7M。那 7M 里 6.4MB 是被 `hold` 持有的数组，几乎不动；每轮产生的短命对象全部被清掉。`G1 Evacuation Pause` 说明这次用的是复制（evacuation），把活对象搬到新 region，然后整块释放旧 region。

## 为什么分代

不分代完全可以正常工作。分代的唯一理由是**优化 GC 性能**。

经验数据：70%~99% 的对象是临时对象，朝生夕死。如果不分代，每次 GC 都要扫描整个堆；分代之后，把新对象集中在一个区域，回收时只处理这块“大概率是垃圾”的内存，效率高得多。

![分代之后，年轻代成为高频回收的主战场](/imgs/jvm/heap/image-20230716201805967.png)

![两代的生命周期与回收频率对照](/imgs/jvm/heap/image-20230716201851585.png)

按对象存活时间分两类：

- 生命周期短的瞬时对象：创建和消亡都非常迅速。
- 生命周期长的对象：极端情况下能和 JVM 生命周期一致。

老年代就是给第二类准备的：它们不该被频繁扫描，扫一次成本也高。

## 内存分配策略

五条规则，按优先级：

![对象内存分配的几条规则](/imgs/jvm/heap/image-20200725103207127.png)

**1. 优先分配到 Eden。** 绝大多数对象在这里出生。

**2. 大对象直接进老年代。** 典型是大数组、长字符串。这样避免在 Eden 和两个 Survivor 之间来回复制大块内存。参数上：

| 收集器 | 控制方式 |
| --- | --- |
| Serial / ParNew | `-XX:PretenureSizeThreshold`（字节数，默认 0 表示不启用） |
| G1 | 超过 region 一半即视为 humongous，直接在老年代 region 分配（本机 region 1M，阈值 512KB） |

这也是为什么“尽量避免频繁创建大对象”：它绕过了年轻代的快速回收路径，直接给老年代增加压力。

**3. 长期存活的对象进老年代。** 年龄到 `MaxTenuringThreshold`（默认 15，4 位年龄位宽的上限）。

**4. 动态年龄判定。** Survivor 中所有同龄对象大小之和超过 Survivor 的一半（`TargetSurvivorRatio=50`），大于等于该年龄的对象直接晋升，不等 15。

**5. 空间分配担保。** Minor GC 前检查老年代剩余连续空间能否容纳最坏情况（所有年轻代对象都晋升），不够就先做一次 Full GC 腾地方。

> 老资料里常见 `-XX:HandlePromotionFailure` 开关，当前版本已经没有这个参数（本机 `PrintFlagsFinal` 查不到）。担保行为由收集器内部实现决定，不需要也不允许手动关。

## TLAB：线程私有的分配缓冲区

堆是共享的，但分配不一定都要抢锁。TLAB（Thread Local Allocation Buffer）在 Eden 里给每个线程划一小块私有区域，分配时只动自己的指针：

![TLAB：Eden 里为每个线程预留一块私有分配区](/imgs/jvm/heap/image-20230716202202019.png)

![TLAB 的由来：避免每次分配都做一次 CAS](/imgs/jvm/heap/image-20200725103843392.png)

```text
Eden: [ TLAB-1 ][ TLAB-2 ][ TLAB-3 ] ... [ 共享剩余区 ]
```

默认参数（本机实测）：

<div class="run-result">
<p>运行结果</p>
<pre><code>UseTLAB                = true
TLABSize               = 0
TLABWasteTargetPercent = 1
MinTLABSize            = 2048</code></pre>
</div>

`TLABSize = 0` 表示按 Eden 大小和线程数自动计算，`MinTLABSize = 2048` 即最小 2KB。`TLABWasteTargetPercent=1` 常被读成“TLAB 占 Eden 的 1%”，其实它控制的是**浪费预算**：所有 TLAB 加起来最多浪费 Eden 的 1%，虚拟机据此反推单个 TLAB 多大。线程越多，单个 TLAB 越小。

分配路径因此是三级：

1. 当前线程的 TLAB 里还有空间 → 指针碰撞，无锁，最快。
2. TLAB 用完 → 向 Eden 申请新的一块（原子操作），或者直接在 Eden 共享区分配。
3. 对象太大，年轻代放不下 → 直接进老年代。

![TLAB 的分配过程：先在私有区指针碰撞，用完再申请新块](/imgs/jvm/heap/image-20230716202223517.png)

TLAB 不需要同步的原因很直接：每个线程只在自己的那块里分配，指针是线程私有的。只有“换一块新的 TLAB”这一步需要原子操作。

`-XX:-UseTLAB` 可以关掉做对比。关掉之后所有分配都在 Eden 共享区做原子操作，高并发下吞吐会明显下降——这是 JVM 里少数“默认开启且几乎不该关”的优化。

## 堆参数速查

![堆空间相关参数的分类小结](/imgs/jvm/heap/image-20200725104832672.png)

| 参数 | 作用 | 默认 |
| --- | --- | --- |
| `-Xms` | 初始堆大小 | 物理内存 1/64 |
| `-Xmx` | 最大堆大小 | 物理内存 1/4 |
| `-Xmn` | 新生代大小 | 由 `NewRatio` 推导 |
| `-XX:NewRatio` | 老年代 : 新生代 | 2 |
| `-XX:SurvivorRatio` | Eden : 单个 Survivor | 8 |
| `-XX:MaxTenuringThreshold` | 晋升年龄上限 | 15 |
| `-XX:TargetSurvivorRatio` | 动态年龄判定的占用比例 | 50 |
| `-XX:+UseTLAB` | 开启 TLAB | 开启 |
| `-XX:TLABWasteTargetPercent` | TLAB 浪费预算 | 1 |
| `-XX:PretenureSizeThreshold` | 大对象阈值（Serial/ParNew） | 0 |
| `-XX:+PrintFlagsInitial` | 打印参数默认值 | — |
| `-XX:+PrintFlagsFinal` | 打印参数最终值（含命令行覆盖） | — |

观察堆的变化，常用这几样工具：

| 工具 | 看什么 | 特点 |
| --- | --- | --- |
| `jcmd` + `jstat` | 各代容量、GC 次数与耗时 | 命令行，生产可用，开销小 |
| VisualVM + Visual GC | Eden/S0/S1/Old 的实时占用 | 图形化，适合本地复现 |
| JFR + JMC | 分配采样、GC 停顿、对象统计 | 低开销，可长期开 |
| MAT | 堆转储的支配树与泄漏嫌疑 | 分析 dump 的标准工具 |
| GCViewer / GCEasy | 日志可视化 | 适合看长时间的趋势 |
| JProfiler | 分配热点、引用链 | 商业工具，定位分配源头快 |

## 逃逸分析：对象真的都在堆上吗

《深入理解 Java 虚拟机》里有一段常被引用的话：随着逃逸分析成熟，“栈上分配”“标量替换”会让“对象都在堆上”不再绝对。这句话需要拆开看。

**逃逸分析**（Escape Analysis）分析一个对象的引用会不会离开方法：

- 只在方法内部使用 → 没有逃逸。
- 被外部方法引用（作为参数传出、赋值给成员字段、作为返回值）→ 发生逃逸。

判断方法很直接：**看 `new` 出来的对象有没有可能在方法外被访问**。

```java
public class EscapeAnalysis {
    public EscapeAnalysis obj;

    // 返回对象：逃逸
    public EscapeAnalysis getInstance() {
        return obj == null ? new EscapeAnalysis() : obj;
    }

    // 赋值给成员字段：逃逸
    public void setObj() {
        this.obj = new EscapeAnalysis();
    }

    // 只在方法内使用：不逃逸
    public void useEscapeAnalysis() {
        EscapeAnalysis e = new EscapeAnalysis();
    }
}
```

基于分析结果，JIT 可以做四件事：

**1. 栈上分配。** 理论上不逃逸的对象可以分配在栈上，随方法结束自动销毁，不用 GC。

![栈上分配：不逃逸的对象随栈帧销毁，不经过 GC](/imgs/jvm/heap/image-20200725133546951.png)

![栈上分配对 GC 压力的影响](/imgs/jvm/heap/image-20200725133347959.png)

![逃逸分析打开与关闭时的分配量对比](/imgs/jvm/heap/image-20200725133513768.png)

![按逃逸与否分类的对象去向](/imgs/jvm/heap/image-20200725133525968.png)

![栈上分配的前提：对象不能在方法外被访问](/imgs/jvm/heap/image-20200725133710578.png)

![不逃逸对象在三类优化里的位置](/imgs/jvm/heap/image-20200725133815196.png)

**2. 同步省略（锁消除）。** 如果一个锁对象只可能被一个线程访问，同步块可以取消：

```java
public void f() {
    Object hellis = new Object();
    synchronized (hellis) {        // hellis 不会逃逸到其他线程
        System.out.println(hellis); // 锁被消除
    }
}
```

![同步省略：锁对象不逃逸，同步块可以被取消](/imgs/jvm/heap/image-20221014102624756-1676176341425-6.png)

**3. 分离对象与标量替换。** 标量是不能再分解的数据（基本类型）；对象是聚合量。不逃逸的对象可以被拆成若干标量，直接放进寄存器：

```java
Point point = new Point(1, 2);
System.out.println(point.x + "," + point.y);

// 标量替换后等价于
int x = 1;
int y = 2;
System.out.println(x + "," + y);
```

这样 `Point` 对象根本不需要存在，堆上也就没有分配。`-XX:+EliminateAllocations` 控制标量替换（默认开启）。

![分离对象与标量替换：聚合量拆成标量后进寄存器](/imgs/jvm/heap/image-20200725135026576.png)

![标量替换前后的代码形态对照](/imgs/jvm/heap/image-20200725134814286.png)

![逃逸分析三类优化的适用条件](/imgs/jvm/heap/image-20200725134836548.png)

**4. 逃逸分析的不足。** 分析本身要花时间，而且无法保证收益大于成本。极端情况下分析完发现所有对象都逃逸，这次分析就白做了。所以 HotSpot 至今**没有真正实现“栈上分配”**——它做的是标量替换，让对象消失，而不是把对象搬到栈上。

这一点可以测出来。用一个不逃逸对象做 1000 万次分配，用 `ThreadMXBean` 统计线程分配字节数：

```java
static class User { int id; String name; }

static void alloc(int i) {
    User u = new User();
    u.id = i;
    u.name = "user";
    sum += u.id;
}
```

<div class="run-result">
<p>运行结果</p>
<pre><code>不逃逸（alloc 内部创建，不出方法）    : 0 MB for 10M objects
逃逸（对象写进静态数组）              : 228 MB for 10M objects</code></pre>
</div>

228MB ÷ 1000 万 ≈ 24 字节/对象，正好是 12 字节对象头 + 8 字节字段 + 对齐。

0MB 那一行说明分配被完全消除了。有意思的是：把 `-XX:-DoEscapeAnalysis -XX:-EliminateAllocations` 都关掉，结果仍然是 0MB——说明这几个开关并不是“分配消不消除”的总闸，C2 在这个例子里用别的方式证明了对象无用。所以这类微基准只能说明“分配被消除了”，说明不了“是哪个开关起的作用”；要观察优化细节，得靠 `-XX:+PrintInlining` 或 fastdebug 版本的 `-XX:+PrintEliminateAllocations`。

结论按现在的 HotSpot 说：

- 对象要么根本没被创建（标量替换、分配消除），要么一定在堆里。
- “对象分配在栈上”不是 HotSpot 的行为，别用它解释 GC 日志里看不到某个对象。
- 逃逸分析的实际收益主要来自**锁消除**和**标量替换**，而不是“栈上分配”。

## 小结

年轻代是对象出生、成长、消亡的地方；老年代放长期存活的对象，主要来自 Survivor 的晋升。普通对象优先在 TLAB 分配，TLAB 满了进 Eden，对象太大就直接进老年代。只回收年轻代叫 Minor GC，回收老年代叫 Major GC，整堆加方法区叫 Full GC，G1 还有按收益挑选 region 的 Mixed GC。

调参前先看日志分清“分配太快”还是“对象不死”，这两种情况的处理方向相反：前者加空间或调年轻代，后者查泄漏。
