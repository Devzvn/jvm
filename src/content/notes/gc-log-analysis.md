---
title: 读懂 GC 日志：从一行 Pause Young 到一次 OOM
section: 监控与调优
order: 44
description: 日志参数在 JDK 9 之后换了写法、每行每个数字的位置含义、Minor 与 Full 的差异，以及一个在 10MB 堆上被 G1 直接打死的例子。
published: false
---

这一组的最后一件工具是**日志**。它不如前几篇的工具花哨，但有一个别人没有的优点：**它不需要你在现场**。

进程跑了一整夜，第二天你只能看到它留下的东西。GC 日志就是虚拟机自己写的病历，而且它从启动那一刻就在写——**前提是你开了它**。

## GC 日志参数

内存分配与垃圾回收的参数列表（原稿口径）：

```text
-XX:+PrintGC                 输出 GC 日志，类似 -verbose:gc
-XX:+PrintGCDetails          输出 GC 的详细日志
-XX:+PrintGCTimeStamps       输出 GC 的时间戳（以基准时间的形式）
-XX:+PrintGCDateStamps       输出 GC 的时间戳（以日期的形式，如 2013-05-04T21:53:59.234+0800）
-XX:+PrintHeapAtGC           在进行 GC 的前后打印出堆的信息
-Xloggc:../logs/gc.log       日志文件的输出路径
```

![GC 日志相关的启动参数](/imgs/jvm/gc-logs/3721373620badccbbfbb5e1b4873aa47.png)

### 今天要先说的一件事：这套写法已经过期

上面这六个参数，在 **JDK 9 被统一日志框架（JEP 158）接管**，JDK 17 上仍然接受，但每一个都会打警告：

<div class="run-result">
<p>运行结果</p>
<pre><code>$ java -Xms10m -Xmx10m -XX:+PrintGCDetails -Xloggc:gc.log -cp . GCUseTest
[0.003s][warning][gc] -Xloggc is deprecated. Will use -Xlog:gc:gc.log instead.
[0.003s][warning][gc] -XX:+PrintGCDetails is deprecated. Will use -Xlog:gc* instead.</code></pre>
</div>

警告不是报错，日志照样会生成。但**新项目没有理由再写这套**。等价的统一日志写法只有一种语法：

```text
-Xlog:<tag set>[:<output>[:<decorators>[:<output-options>]]]
```

对应的三个常用形式：

```bash
-Xlog:gc                                   # 只打 GC 汇总行
-Xlog:gc*                                  # 打全部 GC 标签（phases、heap、age、task…）
-Xlog:gc*:file=gc.log:time,uptime,level,tags:filecount=5,filesize=50M
```

最后一条是生产上该用的：**滚动、限量、带时间**。不加 `filecount` 和 `filesize` 的 GC 日志会一直长，最后把磁盘写满——这是"开了日志反而出事故"的经典原因。

`-Xlog` 的标签选择器里，`gc*` 表示所有以 `gc` 开头的标签。想看晋升年龄分布用 `-Xlog:gc+age=trace`，想看存活对象年龄直方图用它就够了；想看每次 GC 的分区明细用 `-Xlog:gc+heap=debug`。

### verbose:gc 与 PrintGCDetails 的差别

`-verbose:gc` 只显示总体的堆变化：

![verbose:gc 的输出：每次 GC 一行，只有总堆的前后大小](/imgs/jvm/gc-collectors/v2-057246e74066aebcac43ecd35579e50e_720w.png)

![verbose:gc 每行各段含义](/imgs/jvm/gc-collectors/v2-9d37908bd00c5ef82f3817a5e75d3f4e_720w.jpg)

`-verbose:gc -XX:+PrintGCDetails` 会带上各分区明细：

![PrintGCDetails 的输出：多了新生代、老年代、元空间的分区前后大小](/imgs/jvm/gc-collectors/v2-2af84ca0008dff9b16609c193e3374fe_720w.png)

![PrintGCDetails 每段的含义](/imgs/jvm/gc-collectors/v2-9026de2898e97fbf79476649d726e605_720w.jpg)

差异就在这里：**没有明细时，你只知道"堆从 22M 降到 1M"；有明细时，你知道是哪一代降的。** 前者只能判断"有没有 GC"，后者才能判断"回收效率如何"。

### 时间戳

```text
-verbose:gc -XX:+PrintGCDetails -XX:+PrintGCTimeStamps -XX:+PrintGCDateStamps
```

![带时间戳的输出：每行前面多了一段日期与相对启动时间](/imgs/jvm/gc-collectors/v2-a4ecc7642ec5c5c9580f999e2cc4f7d6_720w.jpg)

两种时间戳含义不同：

- `PrintGCTimeStamps`：相对 JVM 启动的秒数，适合算间隔
- `PrintGCDateStamps`：绝对时间（带时区），适合和其他系统日志对齐

**排查线上问题必须两个都开。** 只有相对时间，你没法把 GC 和应用日志对上；只有绝对时间，你没法精确算 GC 间隔（因为秒级精度）。

### 输出到文件

```bash
-Xloggc:/path/to/gc.log
```

原稿这句注在 JDK 17 上会触发前面那条 deprecation 警告，等价写法是 `-Xlog:gc:file=/path/to/gc.log`。

## 日志分类：先分清是哪种 GC

在读具体数字之前，先要认出这一行是哪种回收。HotSpot 按回收区域分成两大类：**部分收集（Partial GC）** 和 **整堆收集（Full GC）**。

部分收集：不是完整收集整个 Java 堆的垃圾收集。又分三种：

- **新生代收集（Minor GC / Young GC）**：只有新生代（Eden、S0、S1）的垃圾收集
- **老年代收集（Major GC / Old GC）**：只有老年代的垃圾收集
  - 目前只有 CMS 会有单独收集老年代的行为
  - **注意，很多时候 Major GC 会和 Full GC 混淆使用，需要具体分辨是老年代还是整堆回收**
- **混合收集（Mixed GC）**：收集整个新生代以及部分老年代的垃圾收集
  - 目前只有 G1 会有这种行为

整堆收集（Full GC）：收集整个 Java 堆和方法区的垃圾收集。

"Major GC 与 Full GC 混淆"这件事值得强调：**很多资料说"Major GC 就是 Full GC"，这在 CMS 时代是错的**。CMS 的 `CMS-concurrent-mark` 只碰老年代；而 `Full GC` 是整堆 + 方法区。看到日志写 `Full GC` 才意味着 STW 收全场。

### 哪些情况会触发 Full GC

- 老年代空间不足
- 方法区空间不足
- 显式调用 `System.gc()`
- Minor GC 进入老年代的数据的平均大小大于老年代的可用内存
- 大对象直接进入老年代，而老年代的可用空间不足

这五条可以归类成两种：**空间不够**（1、2、4、5）和**人让它做**（3）。第 3 条尤其要注意——很多框架在启动或者配置变更时会调 `System.gc()`，日志里会明确写 `(System.gc())`：

<div class="run-result">
<p>运行结果</p>
<pre><code>GC(0) Pause Full (System.gc()) 13M-&gt;0M(8M) 0.973ms</code></pre>
</div>

第六组讲 `System.gc()` 时用过这行日志。括号里的 `System.gc()` 就是**触发原因**，这是读 GC 日志时最先要看的东西。

## 日志结构剖析

### 收集器名字

日志里新生代、老年代的名字由**收集器**决定，这也是从日志反推收集器的唯一办法：

```text
使用 Serial 收集器，新生代名字是 Default New Generation，显示为 [DefNew
使用 ParNew 收集器，新生代名字变成 [ParNew，意思是 Parallel New Generation
使用 Parallel Scavenge 收集器，新生代名字是 [PSYoungGen
使用 Parallel Old 收集器，老年代名字是 [ParOldGen
使用 G1 收集器，显示 Garbage-First Heap
```

记住两条就能覆盖大部分情况：**名字里的 `PS` = Parallel Scavenge 家族，`DefNew` = Serial**。

### Allocation Failure

<div class="run-result">
<p>运行结果</p>
<pre><code>Allocation Failure</code></pre>
</div>

表明本次引起 GC 的原因是因为**新生代中没有足够的空间能够存储新的数据了**。

这是最常见的触发原因，也是最"正常"的一种。看到它不用紧张——年轻代满了就该收。要紧张的是 `Metadata GC Threshold`、`GCLocker Initiated GC`、`System.gc()`、`to-space exhausted` 这些。

### 括号内外的四个数字

通过图示可以发现 GC 日志的规律一般都是：**GC 前内存占用 → GC 后内存占用（该区域内存总大小）**。

<div class="run-result">
<p>运行结果</p>
<pre><code>[PSYoungGen: 5986K-&gt;696K(8704K)] 5986K-&gt;704K(9216K)</code></pre>
</div>

- **中括号内**：GC 回收前新生代占用、回收后大小、（新生代总大小）
- **中括号外**：GC 回收前新生代 + 老年代占用、回收后大小、（新生代 + 老年代总大小）

读法：`5986K->696K` 是新生代从 5.8MB 降到 0.68MB，回收了 5.1MB；括号外 `5986K->704K` 说明整个堆也只降了 5.1MB，**这意味着老年代基本没变**。如果括号外降得比括号内少，说明有对象晋升到了老年代。

**括号外的差值 < 括号内的差值 = 有晋升。** 这是判断"年轻代回收效率"最快的一招。

### GC 时间：user、sys、real

日志里有三个时间：

- **user**：进程执行用户态代码（核心之外）所使用的时间。这是执行此进程所使用的实际 CPU 时间，其他进程和此进程阻塞的时间并不包括在内。在垃圾收集的情况下，表示 GC 线程执行所使用的 CPU 总时间
- **sys**：进程在内核态消耗的 CPU 时间，即在内核执行系统调用或等待系统事件所使用的 CPU 时间
- **real**：程序从开始到结束所用的时钟时间。这个时间包括其他进程使用的时间片和进程阻塞的时间（比如等待 I/O 完成）。**对于并行 GC，这个数字应该接近（用户时间 + 系统时间）/ 垃圾收集器使用的线程数**

![user、sys、real 三个时间的关系](/imgs/jvm/gc-collectors/v2-aa0cfe2ee5f8f44bec8bf6ffadbd4522_720w.jpg)

原稿有一句非常实用的推断：

> 由于多核的原因，一般的 GC 事件中，real time 是小于 sys + user time 的，因为一般是多个线程并发去做 GC。如果 real > sys + user time 的话，则你的应用可能存在下列问题：**IO 负载非常重或者 CPU 不够用**。

这条经验可以用它的反面验证：**单线程 GC 时 real ≈ user + sys**。所以：

- `real` 远小于 `user + sys`：并行效果好，GC 线程真的在并行干活
- `real` 接近或大于 `user + sys`：**GC 线程在等东西**——要么 CPU 被别的进程抢了，要么线程在等 I/O 或者被操作系统挂起

第二种情况在容器里很常见：CPU limit 设得比 GC 线程数还低，GC 线程排队，`real` 就被拉长了。此时的停顿不是收集器算法的问题，是配额问题。

## Minor GC 日志

原稿给了一行完整的 Minor GC 日志：

<div class="run-result">
<p>运行结果</p>
<pre><code>2020-11-20T17:19:43.265-0800: 0.822: [GC (Allocation Failure) [PSYoungGen: 76800K-&gt;8843K(89600K)] 76800K-&gt;8449K(294400K), 0.0083714 secs] [Times: user=0.02 sys=0.01, real=0.01 secs]</code></pre>
</div>

![Minor GC 一行日志的分段解析](/imgs/jvm/gc-logs/b031fce916ceac099b29fed0e5b9b06d.png)

逐段读：

| 片段 | 含义 |
| --- | --- |
| `2020-11-20T17:19:43.265-0800` | 绝对时间，`-0800` 时区 |
| `0.822` | 相对 JVM 启动 0.822 秒 |
| `[GC` | 这是 Minor GC（没有 `Full`） |
| `(Allocation Failure)` | 触发原因：新生代空间不足 |
| `[PSYoungGen: 76800K->8843K(89600K)]` | 新生代 75MB → 8.6MB，总容量 87.5MB |
| `76800K->8449K(294400K)` | 整堆 75MB → 8.25MB，总容量 287.5MB |
| `0.0083714 secs` | 本次停顿 8.37ms |
| `[Times: user=0.02 sys=0.01, real=0.01 secs]` | CPU 时间 20ms + 10ms，墙钟 10ms |

三个可以马上得出的结论：

1. **`PSYoungGen`** → 收集器是 Parallel Scavenge。
2. **回收率**：新生代降了 67957K，整堆降了 68351K——**整堆降得比新生代还多**，说明这次还顺手回收了一点老年代，或者 GC 前后有并发分配。正常情况下整堆降幅应 ≤ 新生代降幅。
3. **`real=0.01` 而 `user=0.02`**：real 小于 user，说明用了多线程（虽然只有 10ms，看起来像单线程的量级，但 20ms 的 CPU 时间塞进 10ms 墙钟，至少两个核在干活）。

`76800K` 这个数字也有信息：它约等于 75MB，而总堆 287.5MB。**年轻代占整堆 26%**，接近 Parallel 默认的 `-XX:NewRatio=2`（老年代:新生代 = 2:1，即新生代占 1/3）。数字对得上。

## Full GC 日志

<div class="run-result">
<p>运行结果</p>
<pre><code>2020-11-20T17:19:43.794-0800: 1.352: [Full GC (Metadata GC Threshold) [PSYoungGen: 10082K-&gt;0K(89600K)] [ParOldGen: 32K-&gt;9638K(204800K)] 10114K-&gt;9638K(294400K), [Metaspace: 20158K-&gt;20156K(1067008K)], 0.0285388 secs] [Times: user=0.11 sys=0.00, real=0.03 secs]</code></pre>
</div>

![Full GC 一行日志的分段解析](/imgs/jvm/gc-logs/5d35b647a2c7e4a90db70219afb4a7b3.png)

和 Minor GC 一比，多了三块信息：

| 片段 | 含义 |
| --- | --- |
| `[Full GC` | 整堆收集，**STW 收全场** |
| `(Metadata GC Threshold)` | 触发原因是元空间达到阈值，不是堆不够 |
| `[PSYoungGen: 10082K->0K(89600K)]` | 新生代被**完全清空**（→ 0K） |
| `[ParOldGen: 32K->9638K(204800K)]` | 老年代几乎清不动（32K → 9638K，涨了） |
| `[Metaspace: 20158K->20156K(1067008K)]` | 元空间几乎没有可回收的 |

四个结论：

1. **`(Metadata GC Threshold)`** —— 这次 Full GC 是**元空间**驱动的，不是堆。常见于大量动态生成类（反射、CGLIB、脚本）或者类加载器泄漏。
2. **新生代 `->0K`** —— Full GC 会清空整个年轻代，所有存活对象要么晋升要么死。所以 Full GC 之后 `YGC` 计数不变但新生代空了。
3. **老年代涨了 9606K** —— 从 32K 涨到 9638K，说明**有对象从年轻代晋升了**。这是 Full GC 的副作用：它顺手做了一次年轻代回收。
4. **`Metaspace 20158K->20156K`** —— 只回收了 2K。元空间里的类几乎都还在被引用，**如果每次 Full GC 后元空间都降不下来且持续上涨，就是类加载器泄漏**。

`real=0.03` 而 `user=0.11`：CPU 时间是墙钟的 3.7 倍，说明并行收集器在用多核。**Full GC 的 `real` 就是这次 STW 的实际长度**，28.5ms 的停顿就是这么来的。

## 一个例子：10MB 堆上的分配

原稿用一段程序演示 GC 过程：

```java
public class GCUseTest {
    static final int _1MB = 1024 * 1024;

    public static void main(String[] args) {
        byte[] allocation1, allocation2, allocation3, allocation4;
        allocation1 = new byte[2 * _1MB];
        allocation2 = new byte[2 * _1MB];
        allocation3 = new byte[2 * _1MB];
        allocation4 = new byte[4 * _1MB];
    }
}
```

启动参数：

```bash
-Xms10m -Xmx10m -XX:+PrintGCDetails
```

原稿的描述（JDK 8 + Parallel）是：

> 首先我们会将 3 个 2M 的数组存放到 Eden 区，然后后面 4M 的数组来了后，将无法存储，因为 Eden 区只剩下 2M 的剩余空间了，那么将会进行一次 Young GC 操作，将原来 Eden 区的内容存放到 Survivor 区，但是 Survivor 区也存放不下，那么就会直接晋级存入 Old 区。

![3 个 2MB 数组进 Eden，4MB 数组放不下，触发 Young GC](/imgs/jvm/gc-collectors/v2-e78361fb6b356707f15a00760e9a8d36_720w.jpg)

![4MB 对象进入 Eden 之后的状态](/imgs/jvm/gc-collectors/v2-a9d8b9c4d5afda165eb886293f4f9085_720w.jpg)

### 今天跑同一段代码的结果

在本机 JDK 17 上，这段代码**三种收集器都 OOM 了**。先看 Serial：

<div class="run-result">
<p>运行结果</p>
<pre><code>$ java -Xms10m -Xmx10m -XX:+UseSerialGC -Xlog:gc -cp . GCUseTest
[0.009s][info][gc] Using Serial
[0.032s][info][gc] GC(0) Pause Young (Allocation Failure) 0M-&gt;0M(9M) 0.485ms
[0.033s][info][gc] GC(1) Pause Young (Allocation Failure) 2M-&gt;2M(9M) 0.540ms
[0.034s][info][gc] GC(2) Pause Young (Allocation Failure) 4M-&gt;4M(9M) 0.259ms
[0.034s][info][gc] GC(3) Pause Young (Allocation Failure) 6M-&gt;6M(9M) 0.253ms
[0.034s][info][gc] GC(4) Pause Full (Allocation Failure) 6M-&gt;6M(9M) 0.485ms
[0.035s][info][gc] GC(5) Pause Full (Allocation Failure) 6M-&gt;6M(9M) 0.842ms
Exception in thread "main" java.lang.OutOfMemoryError: Java heap space</code></pre>
</div>

这段日志本身就很有教学价值，注意 `2M->2M`、`4M->4M`、`6M->6M`：**前后一样大，回收率 0%**。因为三个数组都是强引用的局部变量，一个都没死。GC(4)、(5) 连做两次 Full，也只回收了 0，最后 OOM——**这是"要得比有的多"，不是内存泄漏**。

Parallel 也一样：

<div class="run-result">
<p>运行结果</p>
<pre><code>$ java -Xms10m -Xmx10m -XX:+UseParallelGC -Xlog:gc -cp . GCUseTest
[0.009s][info][gc] Using Parallel
[0.035s][info][gc] GC(0) Pause Young (Allocation Failure) 6M-&gt;6M(9M) 0.576ms
[0.035s][info][gc] GC(1) Pause Young (Allocation Failure) 6M-&gt;6M(9M) 0.331ms
[0.037s][info][gc] GC(2) Pause Full (Allocation Failure) 6M-&gt;6M(9M) 1.701ms
[0.037s][info][gc] GC(3) Pause Young (Allocation Failure) 6M-&gt;6M(9M) 0.095ms
[0.039s][info][gc] GC(4) Pause Full (Allocation Failure) 6M-&gt;6M(9M) 1.740ms
Exception in thread "main" java.lang.OutOfMemoryError: Java heap space</code></pre>
</div>

G1 更彻底，连 GC 日志都没来得及打，直接 OOM。而 64MB 堆就一切正常：

<div class="run-result">
<p>运行结果</p>
<pre><code>$ java -Xms64m -Xmx64m -Xlog:gc -cp . GCUseTest
[0.008s][info][gc] Using G1
10485760</code></pre>
</div>

### 为什么原稿的演示今天不复现

三个原因叠在一起：

1. **10MB 堆太小**。堆 10MB、新生代按 `NewRatio` 只有 3MB 左右，三个 2MB 数组就塞满了，第 4 个 4MB 必然触发回收。而回收后三个数组都活着，Survivor 只有几百 KB，只能晋升；老年代也装不下 6MB + 4MB，于是 Full GC 再 OOM。
2. **G1 的 Humongous 机制**。G1 下 `RegionSize` 默认 1MB，**超过 RegionSize/2（512KB）的对象就是 Humongous**，需要连续的 Region。4MB 数组要 4 个连续 Region，10MB 堆里腾不出连续空间，直接 OOM。这解释了为什么 G1 连日志都没打——它在 Humongous 分配阶段就失败了。
3. **原稿的 JDK 8 环境下**，`NewRatio` 和其它人体工程学算法的具体取值让这个尺寸刚好走通，但那个"刚好"非常脆弱。

所以要演示这个分配过程，参数得放大：`-Xms64m -Xmx64m` 才能看到"3 个 2MB 进 Eden、4MB 让 Eden 满、触发 Young GC"的完整过程。

这个"跑不通"本身比跑通更有价值：**它说明 GC 行为对堆大小极其敏感，抄别人的参数和抄别人的例子一样不可靠。**

## 一次真正该看的日志

下面是本机 `GCTest`（每 40ms 分配 100KB，20 次清一次）在 64MB G1 下的详细日志：

<div class="run-result">
<p>运行结果</p>
<pre><code>[9.878s][info][gc,start    ] GC(0) Pause Young (Normal) (G1 Evacuation Pause)
[9.878s][info][gc,task     ] GC(0) Using 2 workers of 15 for evacuation
[9.879s][info][gc,phases   ] GC(0)   Pre Evacuate Collection Set: 0.0ms
[9.879s][info][gc,phases   ] GC(0)   Merge Heap Roots: 0.0ms
[9.879s][info][gc,phases   ] GC(0)   Evacuate Collection Set: 0.9ms
[9.879s][info][gc,phases   ] GC(0)   Post Evacuate Collection Set: 0.1ms
[9.879s][info][gc,heap     ] GC(0) Eden regions: 23-&gt;0(31)
[9.879s][info][gc,heap     ] GC(0) Survivor regions: 0-&gt;2(3)
[9.879s][info][gc,heap     ] GC(0) Old regions: 0-&gt;0
[9.879s][info][gc,heap     ] GC(0) Humongous regions: 0-&gt;0
[9.879s][info][gc,metaspace] GC(0) Metaspace: 169K(384K)-&gt;169K(384K) NonClass: 160K(256K)-&gt;160K(256K)
[9.879s][info][gc          ] GC(0) Pause Young (Normal) (G1 Evacuation Pause) 22M-&gt;1M(64M) 1.166ms
[9.879s][info][gc,cpu      ] GC(0) User=0.00s Sys=0.00s Real=0.00s</code></pre>
</div>

这几行的信息密度远高于 `-Xlog:gc`：

- **`(G1 Evacuation Pause)`** —— G1 把"复制存活对象"叫 Evacuation，这就是年轻代回收
- **`Using 2 workers of 15 for evacuation`** —— 15 个并行 GC 线程只用了 2 个。**G1 会按待回收 Region 的数量动态决定用几个线程**，不是每次都开满
- **`Eden regions: 23->0(31)`** —— 23 个 Eden Region 被清空，当前共 31 个（31MB）
- **`Survivor regions: 0->2(3)`** —— 有 2 个 Region 的存活对象被挪进 Survivor
- **`Old regions: 0->0`** —— 没有对象晋升到老年代，**这次回收很高效**
- **`22M->1M(64M)`** —— 堆从 22MB 降到 1MB，回收了 95%
- **`1.166ms`** —— 这是这次 STW 的真实长度

对照第六组讲 G1 时的五阶段，这几行正好是"回收过程"的可观测版本：`start` → `task`（选线程）→ `phases`（各阶段耗时）→ `heap`（分区变化）→ 汇总行 → `cpu`。**日志的标签层级（`gc,phases`、`gc,heap`）就是 G1 内部结构的投影。**

## 日志分析工具

手读日志能解决单次问题，找趋势要靠工具。

```bash
-Xloggc:/path/to/gc.log          # 老写法
-Xlog:gc*:file=/path/to/gc.log   # 新写法
```

### GCEasy

- 一款在线的 GC 日志分析网站
- 可以通过 GC 日志分析进行**内存泄露检测、GC 停顿原因分析、JVM 配置建议优化**，可以免费使用（部分服务收费）
- 官网：[gceasy.io](https://gceasy.io/)

![GCEasy 的分析结果：吞吐量、停顿时间、各代大小趋势与优化建议](/imgs/jvm/gc-collectors/v2-fb392c0dc14310e478db0aec1d4b778b_720w.jpg)

它的价值在于**直接给结论**：吞吐量百分比、最大停顿、平均停顿，以及"你的堆设置可能导致 X 问题"的建议。代价是要把日志上传到第三方——**生产日志可能含类名、SQL、业务标识，上传前要确认合规**。

### GCViewer

- 一款离线版的 GC 日志分析工具，免费、开源
- 可用于可视化查看由 SUN/Oracle、IBM、HP 和 BEA 虚拟机产生的垃圾收集器日志
- 可用于可视化 `-verbose:gc` 和 `-Xloggc:` 生成的数据，还能计算与垃圾回收相关的性能指标（吞吐量、累积暂停、最长暂停等）。**通过修改分代大小或初始堆大小来调优时，这个功能非常有用**
- 源码与运行版本：github.com/chewiebug/GCViewer
- 双击 `gcviewer-1.3x.jar` 或 `java -jar gcviewer-1.3x.jar`（需要 Java 1.8）即可启动 GUI

![GCViewer 的曲线视图：堆占用、GC 事件、停顿时间分布](/imgs/jvm/gc-collectors/v2-cb68659885def654cf689f1816c73299_720w.jpg)

**GCViewer 是离线工具，这一点在合规上直接胜出。** 它的曲线能看出两种典型形状：

- **锯齿形稳定**：正常，每次 GC 都回落到基线
- **阶梯形上升**：基线本身在抬高，泄漏或者缓存无上限

### 其他

常用的还有 **GCHisto、GCLogViewer、HPjmeter、garbagecat**。

![其他 GC 日志分析工具](/imgs/jvm/gc-logs/d2a6089d02b80d70a8b390dd0c27d420.png)

选型只看三点：能不能离线（合规）、认不认新版日志格式（`-Xlog` 的格式和 JDK 8 差异很大）、给不给趋势（单次分析用不上工具）。

## 三张图收尾

原稿在这里给了四张典型的日志截图，可以当"眼熟"训练。前两张来自 Parallel 体系，后两张是另一套环境下的同类型回收——**同一个事件，两家日志的排版不一样**：

![Young GC：Parallel 体系下的一次新生代回收](/imgs/jvm/gc-collectors/v2-9e59d538d6715ffe08cb59bba2c9fc14_720w.jpg)

![Full GC：同一套日志格式，多了 Full 标记和整堆段](/imgs/jvm/gc-collectors/v2-b5d4d3e7927145bfe28aa2051d319bcf_720w.jpg)

![Minor GC 的日志截图：一次 Pause Young 的完整一行](/imgs/jvm/gc-logs/1d30463d32ac6e2601e35f438e232f9a.png)

![Full GC 的日志截图：多了老年代与元空间段](/imgs/jvm/gc-logs/c9de718d3097b70b17f6b4ceb38f278b.png)

以及开篇那张图——它把整章的位置摆出来了：

![GC 日志在整门课里的位置：分配、回收、观测](/imgs/jvm/gc-logs/ab6be5fe4cf081d20e17969cce1ba554.jpeg)

## 结论

- 老式日志参数在 JDK 9 被统一日志接管，JDK 17 上全部 deprecated。新写法是 `-Xlog:gc*:file=...:time,uptime:filecount=5,filesize=50M`。
- 读日志先看三个东西：**是不是 `Full`、括号里的触发原因、括号外降幅与括号内降幅的差**。
- `real < user + sys` 说明并行有效；`real ≥ user + sys` 说明 GC 线程在等 CPU 或 I/O，先查容器配额。
- `PS`/`DefNew`/`ParNew`/`Garbage-First` 是从日志反推收集器的唯一线索。
- `Metaspace` 回收不动 + 持续上涨 = 类加载器泄漏，不是堆泄漏。
- 那个 10MB 的例子今天三种收集器都 OOM：堆太小、G1 的 Humongous 要连续 Region。**GC 行为对堆大小极度敏感，例子和参数都不能照抄。**
- 生产 LOG 用 GCEasy 前先想合规；GCViewer 离线，形状一看就懂：锯齿正常，阶梯是泄漏。

## 这一组写完了

七组文章到这里全部写完。回到第一篇那句话：**无监控，不调优。**

这一组从"七个生产问题"开始，经过参数、三个命令行工具、四个命令行工具、GUI、MAT、三个替代品，最后落到日志。它们的顺序其实是一次真实的排查顺序：

**现象 → 参数与基线 → 采样 → 快照 → 归因 → 修复 → 验证。**

真正难的不是任何一个工具，而是知道"下一步该问什么"。工具会换（jhat 没了、jmap -heap 没了、JMC 搬出 JDK 了），问题不会换。
