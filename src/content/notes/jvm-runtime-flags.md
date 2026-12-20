---
title: 运行时参数：三类写法、加在哪、常用选项
section: 监控与调优
order: 38
description: 标准参数、-X、-XX 三类的区别，参数加到 IDEA/jar/Tomcat/运行中进程的四种方式，以及堆、OOM、收集器、GC 日志四组常用选项。
published: false
---

上一篇讲的是"先量再改"。这一篇讲"改"的那一半里最具体的东西：**命令行参数**。

参数是整门课里唯一能立刻见效的知识点，也是最容易被抄错的地方——网上流传的清单里，有相当一部分参数在你手上的 JDK 上已经不存在了。本文基线 **JDK 25 LTS**，输出取自本机 `java 17.0.17`。

![「JVM 运行时参数」整章的思维导图：参数分类、添加方式、常用选项与代码读取四条线](/imgs/jvm/jvm-runtime-flags/ac020a8109fb21fe9df92b79e85b928c.jpeg)

## 三种写法，三种稳定性

参数按前缀分三类，区分的依据是"官方承诺它不会变"的程度，不是重要性。

### 类型一：标准参数选项

特点：比较稳定，后续版本基本不会变化，**以 `-` 开头**。

各种选项可以通过 `java -help` 或 `java -?` 看到：

![java -help 列出的标准选项](/imgs/jvm/jvm-runtime-flags/0f1031185ef3511dfe18860c40da2821.png)

标准参数里最常被问的是这两个：

```text
-server
-client
```

原稿的说法是：HotSpot 有两种模式，server 和 client。32 位 Windows 默认 client，要用 server 需要至少 2 个 CPU 和 2G 物理内存；client 模式适用于内存较小的桌面应用，默认使用 Serial 串行收集器；64 位机器只支持 server 模式，适用于需要大内存的应用程序，默认使用并行收集器。

这段话描述的是 JDK 8 及更早的时代。**今天它只剩历史意义**：

- 从 JDK 9 起，32 位 x86 的 client 版虚拟机被取消，`-client` 在 64 位平台上被静默忽略。本机实测：

<div class="run-result">
<p>运行结果</p>
<pre><code>$ java -client -version
java version "17.0.17" 2025-10-21 LTS
Java(TM) SE Runtime Environment (build 17.0.17+8-LTS-360)
Java HotSpot(TM) 64-Bit Server VM (build 17.0.17+8-LTS-360, mixed mode, sharing)</code></pre>
</div>

没有警告，没有报错，`-client` 被直接丢掉。所以"用 `-client` 让启动更快"这条老经验，在 JDK 17 上不成立——启动优化现在走 CDS/AppCDS 与 AOT cache，不是换 client 版。

- server 与 client 的差别，本质是 **C1 与 C2 的取舍**（第一组讲过）：client 只用 C1，编译快、峰值低；server 是 C1+C2 分层编译。JDK 9 之后只剩后者。

### 类型二：-X 参数

特点：非标准化参数，功能比较稳定，但官方说后续版本可能会变更，**以 `-X` 开头**。运行 `java -X` 可以看到全部：

![java -X 列出的非标准选项](/imgs/jvm/jvm-runtime-flags/ea09341f63ba804042807e5ba0b1edca.png)

跟 JIT 编译模式相关的三个最常用：

```text
-Xint     禁用 JIT，所有字节码都被解释执行，这个模式的速度是最慢的
-Xcomp    所有字节码第一次使用都被编译成本地代码，然后再执行
-Xmixed   混合模式，默认模式，让 JIT 根据程序运行的情况，有选择地将某些代码编译成本地代码
```

第一组实测过这三个模式的差距：同一个质数判定循环，`-Xmixed` 8703ms、`-Xint` 106162ms（12.2 倍）、`-Xcomp` 11912ms。`-Xcomp` 启动慢，因为所有方法第一次调用都要编译。

`-Xms`、`-Xmx`、`-Xss` 严格说属于第三类，只是习惯上写成 `-X` 形式，它们是等价简写：

- `-Xms` 设置初始 Java 堆大小，等价于 `-XX:InitialHeapSize`
- `-Xmx` 设置最大 Java 堆大小，等价于 `-XX:MaxHeapSize`
- `-Xss` 设置 Java 线程堆栈大小，等价于 `-XX:ThreadStackSize`

用等价形式验证一下：

<div class="run-result">
<p>运行结果</p>
<pre><code>$ java -Xms60m -Xmx60m -XX:SurvivorRatio=8 -cp . GCTest
$ jinfo -flag MaxHeapSize 34380
-XX:MaxHeapSize=62914560</code></pre>
</div>

`62914560 / 1024 / 1024 = 60`，`-Xmx60m` 就是 `MaxHeapSize=60m`。

### 类型三：-XX 参数

特点：非标准化参数，**使用最多**，属于实验性、不稳定，**以 `-XX` 开头**，主要用于开发和调试 JVM。

![-XX 参数的两种形式：Boolean 型与键值型](/imgs/jvm/jvm-runtime-flags/178a34517c3cb8df2181c03c6514b5b5.png)

格式只有两种：

```text
# Boolean 型：+ 表示开启，- 表示关闭
-XX:+UseG1GC                 # 启用 G1 收集器
-XX:+UseAdaptiveSizePolicy   # 自动调整新生代大小与 Survivor 比例

# 键值型
-XX:<option>=<number>        # 数值，可带单位 k/K、m/M、g/G
-XX:NewSize=1024m            # 新生代初始大小 1024 兆
-XX:MaxGCPauseMillis=500     # GC 停顿时间目标 500 毫秒
-XX:GCTimeRatio=19           # 吞吐量目标
-XX:NewRatio=2               # 老年代 : 新生代 = 2 : 1

-XX:<option>=<string>        # 字符串
-XX:HeapDumpPath=/usr/local/heapdump.hprof
```

一个最容易写错的地方：**Boolean 参数漏掉 `+` 号**。`-XX:UseG1GC` 是非法写法，正确的是 `-XX:+UseG1GC`。原稿里 `-XX:UseParNewGC`、`-XX:UseG1GC` 这类写法都缺了 `+`，抄参数表时要留意。

### 特别地：-XX:+PrintFlagsFinal

这个参数值得单独说，因为它是**唯一能告诉你"这个 JDK 到底有哪些参数、默认值是多少"的办法**：

```text
-XX:+PrintFlagsFinal
```

- 输出所有参数的名称和默认值
- 默认**不包括** Diagnostic 和 Experimental 的参数
- 可以配合 `-XX:+UnlockDiagnosticVMOptions` 和 `-XX:+UnlockExperimentalVMOptions` 使用

注意后两个解锁参数的正确拼写是 `UnlockExperimentalVMOptions`（原稿写作 `UnlockExperimentVMOptions`，少了一个 `al`，写了会报 `Unrecognized VM option`）。

## 参数加在哪

四种入口，按项目形态选。

### IDEA

在 Run/Debug Configurations 的 VM options 里填：

![IDEA 中配置 VM options 的位置](/imgs/jvm/jvm-runtime-flags/eb055fedb42bdf78cde9279014f81d19.png)

![IDEA 配置界面的完整视图](/imgs/jvm/jvm-runtime-flags/b51d1187723fc22c8cb10ec41c475a16.png)

### 运行 jar 包

```bash
java -Xms512m -Xmx1024m -jar app.jar
```

![命令行运行 jar 包时直接带上参数](/imgs/jvm/jvm-runtime-flags/dc1fb5e9538723a1536a28555a290c7f.png)

### 通过 Tomcat 运行 war 包

- Linux：在 `tomcat/bin/catalina.sh` 中添加 `JAVA_OPTS="-Xms512M -Xmx1024M"`
- Windows：在 `catalina.bat` 中添加 `set "JAVA_OPTS=-Xms512M -Xmx1024M"`

### 程序运行过程中

用 `jinfo` 改：

```bash
# 非 Boolean 型
jinfo -flag <name>=<value> <pid>

# Boolean 型
jinfo -flag [+|-]<name> <pid>
```

但能改的极少：**只有被标记为 `manageable` 的参数才能实时修改**。堆大小、收集器这类结构性参数一个都改不了，能改的多是日志、JIT 开关这类。别指望线上靠 jinfo 救火。

## 常用参数：四组

### 第一组：打印设置的 XX 选项

```bash
java -XX:+PrintFlagsInitial   # 查看所有 JVM 参数的初始值
java -XX:+PrintFlagsFinal     # 查看所有 JVM 参数的最终值
java -XX:+PrintCommandLineFlags  # 查看已被用户或 JVM 设置过的参数
```

![打印 XX 选项及值的命令与输出](/imgs/jvm/jvm-runtime-flags/8a24bc9ef64cf4f5b929f9e3f1a2c757.png)

`PrintCommandLineFlags` 是排查"到底谁把这台机器的堆改成了 8G"的第一手段，因为它只列**被显式赋值或由人体工程学决定的**参数。本机实测：

<div class="run-result">
<p>运行结果</p>
<pre><code>$ java -XX:+PrintCommandLineFlags -version
-XX:ConcGCThreads=4 -XX:G1ConcRefinementThreads=15 -XX:GCDrainStackTargetSize=64
-XX:InitialHeapSize=533811776 -XX:MarkStackSize=4194304 -XX:MaxHeapSize=8540988416
-XX:MinHeapSize=6815736 -XX:+PrintCommandLineFlags -XX:ReservedCodeCacheSize=251658240
-XX:+SegmentedCodeCache -XX:+UseCompressedClassPointers -XX:+UseCompressedOops
-XX:+UseG1GC -XX:-UseLargePagesIndividualAllocation</code></pre>
</div>

输出里没有 `UseParallelGC`，有 `UseG1GC`——这就是"这台机器默认用什么收集器"的确定答案。`MaxHeapSize=8540988416` 约 7.95GB，是本机 32GB 物理内存的 1/4，这是 JVM 的人体工程学默认值，不是你设的。

### 第二组：堆、栈、方法区

![堆、栈、方法区等内存大小的相关参数](/imgs/jvm/jvm-runtime-flags/b04cca0ad452e4841997dbccec0b8a5b.png)

这组参数里有个著名的坑，原稿专门标了：

> 虽然默认参数 `-XX:SurvivorRatio=8`，但如果不显式设置，实际上 Eden : S0 : S1 = 6 : 1 : 1（默认情况下 `-XX:+UseAdaptiveSizePolicy` 是开启的，即使关闭该选项，未显式设置 `-XX:SurvivorRatio=8`，实际比例仍是 6 : 1 : 1）。只要显式设置 `-XX:SurvivorRatio=8`，则 Eden : S0 : S1 = 8 : 1 : 1。

也就是说"默认值 8"和"实际行为 6:1:1"是两件事。默认值指的是**参数的值**，实际比例由自适应策略决定。

再补一条今天更要紧的：**在 G1 下 `SurvivorRatio` 不再是主要调节手段**。G1 的年轻代大小由 `-XX:G1NewSizePercent`（默认 5%）和 `-XX:G1MaxNewSizePercent`（默认 60%）控制，Eden 与 Survivor 的比例由 Region 动态分配。本机实测（`-Xms60m -Xmx60m -XX:SurvivorRatio=8`，G1）：

<div class="run-result">
<p>运行结果</p>
<pre><code>$ jstat -gc 34380
   S0C      S1C      S0U      S1U       EC       EU       OC       OU
   0.0   2048.0      0.0   1824.1  32768.0   1024.0  26624.0      0.0</code></pre>
</div>

Eden 32768K、Survivor 2048K，比例 16:1，完全不是 8:1。**在 G1 上调 SurvivorRatio 基本无效**，想控制晋升速度应该调 `-XX:MaxTenuringThreshold` 或直接看 `-Xlog:gc+age=trace` 的实际年龄分布。

### 第三组：OOM 相关

![OutOfMemory 相关的选项](/imgs/jvm/jvm-runtime-flags/cdec99af99f2113aa925e4d736e1f29c.png)

最该默认开启的两个：

```text
-XX:+HeapDumpOnOutOfMemoryError
-XX:HeapDumpPath=/path/to/dumps
```

顺带一个运维技巧，原稿给了完整脚本。以部署在 Linux `/opt/Server` 的 `Server.jar` 为例：

（1）在 run.sh 启动脚本中加参数：

```bash
-XX:OnOutOfMemoryError=/opt/Server/restart.sh
```

（2）`restart.sh`：

```bash
# Linux
#!/bin/bash
pid=$(ps -ef | grep Server.jar | awk '{if($8=="java"){print $2}}')
kill -9 $pid
cd /opt/Server/; sh run.sh
```

```bat
:: Windows
echo off
wmic process where Name='java.exe' delete
cd D:\Server
start run.bat
```

`-XX:OnOutOfMemoryError` 会在 OOM 时执行指定命令，注意它是**在虚拟机进程里 fork 出来的**，此时堆已经满了，脚本要尽量轻。原稿脚本里的 `pf -ef` 是 `ps -ef` 的笔误。

### 第四组：收集器相关

![7 款经典垃圾收集器与垃圾分代之间的关系](/imgs/jvm/jvm-runtime-flags/32495137a664719a774928009cd5ca7d.png)

![垃圾收集器的组合关系（该图已更新到 JDK 14）](/imgs/jvm/jvm-runtime-flags/b8d93fd461defc0676e258695cf2df77.png)

原稿对这张组合图有四条注解，把版本线讲清楚了：

- 把图中虚线都看作实线，是 JDK 8 之前（不含 JDK 8）的组合关系
- CMS 与 MSC 之间那条线指 CMS 失败时启动 MSC（Serial Old）作为后备
- JDK 8 废弃了两条红色虚线组合（JEP 173），JDK 9 移除（JEP 214）
- JDK 14 弃用了绿色虚线组合（JEP 366），并删除了青色虚线框中的 CMS（JEP 363）

![JDK 8 的默认组合：Parallel Scavenge + Parallel Old](/imgs/jvm/jvm-runtime-flags/fc6acd4182184d19f10da01e2704c7e7.png)

这张"JDK 8 默认 Parallel Scavenge + Parallel Old"的结论，到今天就过期了。**JDK 9 起默认是 G1**（服务端），本机 `PrintCommandLineFlags` 里 `-XX:+UseG1GC` 就是证据。JDK 27 起 G1 在全部环境（含 32 位）默认。

查看默认收集器：

```bash
-XX:+PrintCommandLineFlags     # 看命令行相关参数，包含使用的收集器
jinfo -flag UseG1GC <pid>      # 看某个进程实际用的
```

下面逐个收集器列参数，并标出哪些已经不可用。

**Serial：**

```text
-XX:+UseSerialGC
```

指定年轻代和老年代都用串行收集器，等价于新生代 Serial + 老年代 Serial Old，可获得最高的单线程收集效率。

**ParNew：**

```text
-XX:+UseParNewGC
-XX:ParallelGCThreads=N
```

`UseParNewGC` 表示年轻代用并行收集器，不影响老年代。**这个参数在 JDK 10 已被移除**（JDK-8151084），JDK 17 上写它会直接启动失败：

<div class="run-result">
<p>运行结果</p>
<pre><code>$ java -XX:+UseParNewGC -version
Unrecognized VM option 'UseParNewGC'
Error: Could not create the Java Virtual Machine.</code></pre>
</div>

原稿说"手动指定使用 ParNew"在今天只能通过"CMS 已不存在、ParNew 单独不可选"来理解：**ParNew 只能与 CMS 组合，CMS 没了，ParNew 也就没有独立入口**。

**Parallel（吞吐量优先）：**

```text
-XX:+UseParallelGC           # 新生代用 Parallel 并行收集器
-XX:+UseParallelOldGC        # 老年代用并行收集器
-XX:ParallelGCThreads=N
-XX:MaxGCPauseMillis=100     # 最大停顿时间（毫秒）
-XX:GCTimeRatio=99           # 垃圾收集时间占比 = 1/(N+1)
-XX:+UseAdaptiveSizePolicy   # 自适应调节策略
```

要点：

- 上面两个参数默认开启一个，另一个也会被开启（相互激活）
- `ParallelGCThreads` 默认：CPU ≤ 8 时等于 CPU 数；CPU > 8 时等于 `3 + [5*CPU_count/8]`
- `MaxGCPauseMillis` 是"尽量达成"，收集器会为此调整堆大小和其他参数，**使用需谨慎**
- `GCTimeRatio` 取值范围 (0, 100)，默认 99，即 GC 时间不超过 1%
- 这两个参数**有矛盾性**：暂停时间越短，Ratio 越容易被超过
- `UseAdaptiveSizePolicy` 开启后，新生代大小、Eden/Survivor 比例、晋升年龄都会被自动调整，让虚拟机自己在堆大小、吞吐量和停顿时间之间找平衡

原稿的 `-XX:MaxGCPauseMills=500` 是笔误，参数名是 `MaxGCPauseMillis`（多了一个 `l`）。

**CMS（低延迟）：**

⚠️ CMS 在 **JDK 14 已被删除**（JEP 363）。下面参数仅作历史理解，在 JDK 17+ 上全部不可用。

```text
-XX:+UseConcMarkSweepGC
-XX:CMSInitiatingOccupancyFraction=92
-XX:+UseCMSCompactAtFullCollection
-XX:CMSFullGCsBeforeCompaction=0
-XX:ParallelCMSThreads=N
```

- `UseConcMarkSweepGC` 开启后会自动打开 `UseParNewGC`，即 ParNew（Young）+ CMS（Old）+ Serial Old（后备）
- `CMSInitiatingOccupancyFraction`：JDK 5 及以前默认 68，JDK 6 起默认 92。内存增长慢就调大，降低触发频率；增长快就调小，避免退化成串行老年代收集
- `UseCMSCompactAtFullCollection`：Full GC 后压缩整理，避免碎片，但压缩不能并发，停顿变长
- `CMSFullGCsBeforeCompaction`：多少次 Full GC 后压缩一次

![CMS 的补充参数](/imgs/jvm/jvm-runtime-flags/6773a57fbee20db49fc61df9b67dc8df.png)

![CMS 的特殊说明](/imgs/jvm/jvm-runtime-flags/2aff75f5c63636037782efa373beef98.png)

**G1：**

```text
-XX:+UseG1GC
-XX:G1HeapRegionSize=4m
-XX:MaxGCPauseMillis=200
-XX:ParallelGCThreads=N
-XX:ConcGCThreads=N
-XX:InitiatingHeapOccupancyPercent=45
-XX:G1NewSizePercent=5
-XX:G1MaxNewSizePercent=60
-XX:G1ReservePercent=10
```

要点：

- `G1HeapRegionSize` 必须是 2 的幂，范围 1MB–32MB，目标是按最小堆大小划出约 2048 个 Region，默认是堆的 1/2000
- `MaxGCPauseMillis` 是期望值（JVM 尽力实现、不保证），**默认 200ms**
- `ParallelGCThreads` 设 STW 时 GC 线程数
- `ConcGCThreads` 设并发标记线程数，建议设为 `ParallelGCThreads` 的 1/4 左右
- `InitiatingHeapOccupancyPercent` 是触发并发 GC 周期的堆占用阈值，**默认 45**，且 `G1UseAdaptiveIHOP` 默认开启，实际阈值会自适应
- `G1NewSizePercent`/`G1MaxNewSizePercent` 默认 5%/60%，控制年轻代占整堆的最小、最大百分比
- `G1ReservePercent` 保留内存区域，防止 to-space 溢出

![Mixed GC 的调优参数](/imgs/jvm/jvm-runtime-flags/22efbd6f09e0f156aeba58d405170208.png)

第六组讲 G1 时提到过两个关键阈值：`G1MixedGCLiveThresholdPercent` 默认 **85**（原稿写的 65 是老版本）、`G1HeapWastePercent` 默认 **5**（原稿写 10）。这两个值在 JDK 11 之后改过，抄老参数表要小心。

### 怎么选垃圾回收器

原稿给了五条，今天基本仍成立：

1. 优先调整堆的大小让 JVM 自适应完成
2. 如果内存小于 100MB，使用串行收集器
3. 如果单核、单机程序，并且没有停顿时间要求，串行收集器
4. 如果是多 CPU、需要高吞吐量、允许停顿时间超过 1 秒，选择并行或者让 JVM 自行选择
5. 如果是多 CPU、追求低停顿时间、需要快速响应（比如延迟不能超过 1 秒，如互联网应用），使用并发收集器；官方推荐 G1，性能高

第 5 条的"现在互联网的项目，基本都是使用 G1"在 2026 年依然准确，而且更强：**G1 从 JDK 9 起就是服务端默认**，JDK 27 起全环境默认（JEP 523）。真正需要额外决策的是"要不要上 ZGC"——堆很大（几十 GB 以上）且停顿要求在个位数毫秒时，才轮到它。

### 第五组：GC 日志

![GC 日志相关选项](/imgs/jvm/jvm-runtime-flags/fb59eb758049a83c3407b75548a22eca.png)

这一组参数是最"过期"的一组。`-XX:+PrintGCDetails`、`-Xloggc` 这些在 JDK 9 被统一日志框架（JEP 158）接管，JDK 17 上仍能用但会警告：

<div class="run-result">
<p>运行结果</p>
<pre><code>$ java -Xms10m -Xmx10m -XX:+PrintGCDetails -Xloggc:gc.log -cp . GCUseTest
[0.003s][warning][gc] -Xloggc is deprecated. Will use -Xlog:gc:gc.log instead.
[0.003s][warning][gc] -XX:+PrintGCDetails is deprecated. Will use -Xlog:gc* instead.</code></pre>
</div>

新写法只有一套：

```text
-Xlog:gc                          # 只打 GC 汇总行
-Xlog:gc*                         # 打全部 GC 标签（含 phases、heap、age）
-Xlog:gc*:file=gc.log:time,uptime # 输出到文件，带时间与运行时长
```

细节在最后一篇讲 GC 日志时展开。

### 第六组：其他参数

![其他常用参数](/imgs/jvm/jvm-runtime-flags/e0c08a75aab0cff55d215c50634efd20.png)

这一组里最值得记住的是 `-XX:+AlwaysPreTouch`：启动时把堆的每一页都摸一遍，避免运行中因缺页而抖动。代价是启动时间变长、常驻内存立刻到顶——容器里要谨慎，因为它会让 RSS 直接顶到 `-Xmx`。

## 用 Java 代码读参数

参数不只能从命令行看，程序自己也能读。`java.lang.management` 包提供了本地和远程监控管理能力，其中 **`ManagementFactory`** 最常用；`Runtime` 类也能拿到内存与 CPU 核数。

原稿给了一个可直接用的监控类：

```java
/**
 * 监控应用服务器的堆内存使用情况，设置阈值进行报警处理
 */
public class MemoryMonitor {
    public static void main(String[] args) {
        MemoryMXBean memorymbean = ManagementFactory.getMemoryMXBean();
        MemoryUsage usage = memorymbean.getHeapMemoryUsage();
        System.out.println("INIT HEAP: " + usage.getInit() / 1024 / 1024 + "m");
        System.out.println("MAX HEAP: " + usage.getMax() / 1024 / 1024 + "m");
        System.out.println("USE HEAP: " + usage.getUsed() / 1024 / 1024 + "m");
        System.out.println("\nFull Information:");
        System.out.println("Heap Memory Usage: " + memorymbean.getHeapMemoryUsage());
        System.out.println("Non-Heap Memory Usage: " + memorymbean.getNonHeapMemoryUsage());

        System.out.println("=======================通过 java 来获取相关系统状态============================ ");
        System.out.println("当前堆内存大小totalMemory " + (int) Runtime.getRuntime().totalMemory() / 1024 / 1024 + "m");
        System.out.println("空闲堆内存大小freeMemory " + (int) Runtime.getRuntime().freeMemory() / 1024 / 1024 + "m");
        System.out.println("最大可用总堆内存maxMemory " + Runtime.getRuntime().maxMemory() / 1024 / 1024 + "m");
    }
}
```

输出（原稿环境）：

<div class="run-result">
<p>运行结果</p>
<pre><code>INIT HEAP: 256m
MAX HEAP: 3614m
USE HEAP: 5m

Full Information:
Heap Memory Usage: init = 268435456(262144K) used = 5383480(5257K) committed = 257425408(251392K) max = 3790077952(3701248K)
Non-Heap Memory Usage: init = 2555904(2496K) used = 4789360(4677K) committed = 8060928(7872K) max = -1(-1K)
=====通过 java 来获取相关系统状态=====
当前堆内存大小totalMemory 245m
空闲堆内存大小freeMemory 240m
最大可用总堆内存maxMemory 3614m</code></pre>
</div>

三个读法要注意的差异：

- `usage.getInit()` 是**初始**堆大小（`-Xms`），`getMax()` 是最大堆（`-Xmx`），`getUsed()` 是当前已用
- `getCommitted()` 是已向操作系统申请的量，介于 used 和 max 之间
- `Non-Heap` 的 `max = -1` 表示**没有上限**，这是元空间的正常表现（不像 JDK 8 的 PermGen 有 `MaxPermSize`）
- `Runtime.totalMemory()` 返回的是当前已提交量（committed），不是 `-Xmx`，所以上面 totalMemory 245m ≠ MAX HEAP 3614m

在微服务里，这类代码常被做成 `/actuator/metrics` 或自定义健康检查；Spring Boot Actuator 的 `jvm.memory.used` 底层就是这几个 MXBean。

## 结论

- 参数按稳定性分三类，`-XX` 最不稳定但用得最多；Boolean 型必须带 `+`/`-`。
- 想知道某台机器到底有哪些参数、默认值多少，`-XX:+PrintFlagsFinal` 是唯一可靠来源，`PrintCommandLineFlags` 则告诉你哪些被显式改过。
- 四种加参数方式里，只有 `jinfo` 能在运行时改，且只能改 `manageable` 的那几个。
- 参数表要按版本核对：`UseParNewGC` 在 JDK 10 移除、`UseConcMarkSweepGC` 在 JDK 14 移除、`SurvivorRatio` 在 G1 下基本无效、G1 的混合回收阈值在 JDK 11 后改过默认值。
- 程序自己读参数走 `ManagementFactory`，`Non-Heap` 的 `max=-1` 是元空间的正常值。

下一篇开始讲工具：先命令行，再图形界面。
