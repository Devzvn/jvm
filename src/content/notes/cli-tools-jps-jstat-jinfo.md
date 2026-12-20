---
title: 命令行工具（一）：jps、jstat、jinfo
section: 监控与调优
order: 39
description: 服务器上没有图形界面时怎么办：找进程、按秒采样堆与 GC、查看和修改参数，三个命令的手感与实测输出。
published: false
---

上一篇把参数讲完了。从一个参数生效到你能看见它的效果，中间隔着"观测"。这一篇开始讲工具，先讲命令行的三个：`jps`、`jstat`、`jinfo`。

为什么先讲命令行？因为**出问题的机器往往是连不上的机器**。容器里没有 GUI，跳板机只有 SSH，很多生产环境连 JDK 的图形工具都不装。命令行工具是唯一一定能用的那一套。

直接引用原稿的两句话，它们是这一组的立场：

> 体会一：使用数据说明问题，使用知识分析问题，使用工具处理问题。
>
> 体会二：无监控，不调优。

![JDK 自带的命令行工具全景](/imgs/jvm/cli-tools/80a432ad4b93590f4c6bac6567f6394d.png)

这张图上大部分命令在 `jdk/bin` 目录里，还有一个共同点：它们都通过 **Attach API** 连到目标进程，读的是虚拟机自己维护的 perf data（`UsePerfData` 默认开启），所以**对应用几乎没有影响**。这也是"监控"和"分析"的分界线——命令行监控可以在生产开，dump 堆不行。

## jps：看有哪些 Java 进程

### 基本情况

`jps`（Java Process Status）：**显示指定系统内所有的 HotSpot 虚拟机进程，可用于查询正在运行的虚拟机进程**。

对本地虚拟机进程来说，**进程的本地虚拟机 ID（LVMID）与操作系统的进程 ID 一致**，所以 `jps` 的输出可以直接喂给 `jstat`、`jmap`、`jstack`。

### 基本语法

```bash
jps [options] [hostid]
```

options：

| 选项 | 作用 |
| --- | --- |
| `-q` | 只显示 LVMID，不显示主类名 |
| `-l` | 输出主类全类名；如果是 jar 包，输出 jar 完整路径 |
| `-m` | 输出启动时传给主类 `main()` 的参数 |
| `-v` | 列出启动时的 JVM 参数 |

本机实测：

<div class="run-result">
<p>运行结果</p>
<pre><code>$ jps -l
42652 jdk.jcmd/sun.tools.jps.Jps
7756 GCTest

$ jps -v
8868 Jps -Dapplication.home=D:\devtools\JDK17 -Xms8m -Djdk.module.main=jdk.jcmd
7756 GCTest -Xms60m -Xmx60m -XX:SurvivorRatio=8</code></pre>
</div>

两个细节值得注意：

- 输出里出现了 `jdk.jcmd/sun.tools.jps.Jps` 自己。`jps` 也是一个 Java 进程，会把自己列出来，脚本里要过滤。
- `-v` 打印的正是你启动时写的参数，**它不告诉你默认值**。默认值要靠 `jinfo -flags` 或 `PrintFlagsFinal`。

`hostid` 用于远程：

```text
<hostName>:[<port>]
```

这是 RMI 注册表中注册的主机名。要远程监控，需要在目标机起 **jstatd**。原稿有一段安全提醒，值得原样保留：

> 对于具有更严格安全实践的网络场所，可能使用一个自定义的策略文件来显示对特定的可信主机或网络访问，尽管**这种技术容易受到 IP 地址欺诈攻击**。如果安全问题无法用定制策略文件处理，那么最安全的操作是不运行 jstatd 服务器，而是在本地使用 jstat 和 jps。

换句话说：**jstatd 没有认证，不要暴露在公网**。真需要远程，走 SSH 端口转发或者 JMX + 认证。

还有一个坑原稿标了：

> 如果某 Java 进程关闭了默认开启的 `UsePerfData`（即 `-XX:-UsePerfData`），那么 `jps` 和 `jstat` 将无法探知该 Java 进程。

这是设计使然：关掉 perf data 就没有计数器文件，工具自然找不到。所以"我加了 `-XX:-UsePerfData` 省内存"，代价是失去可观测性。

### 一个配合用的例子

![jps 找到进程后再用其他工具查看](/imgs/jvm/cli-tools/image-20240124233653558.png)

原稿举的例子是个等待输入的 `ScannerTest`：

```java
public class ScannerTest {
    public static void main(String[] args) {
        Scanner scanner = new Scanner(System.in);
        String next = scanner.next();
    }
}
```

这类进程用 `jps` 最好找——它卡在 `main` 里等输入，`jstack` 一看就是 `READ` 状态的 `Scanner` 调用，不像业务线程那样需要猜。

## jstat：按秒看堆与 GC

### 基本情况

`jstat`（JVM Statistics Monitoring Tool）：**用于监视虚拟机各种运行状态信息的命令行工具。它可以显示本地或远程虚拟机进程中的类装载、内存、垃圾收集、JIT 编译等运行数据**。

> 在没有 GUI 图形界面、只提供纯文本控制台环境的服务器上，它将是运行期定位虚拟机性能问题的首选工具。常用于检测垃圾回收问题以及内存泄漏问题。

这句话是 `jstat` 的全部价值：**它是唯一能"连续采样"的命令行工具**。`jmap` 给的是一个快照，`jstat` 给的是曲线。

### 基本语法

```bash
jstat -<option> [t] [-h<lines>] <vmid> [<interval> [<count>]]
```

```bash
jstat -h
jstat -help
```

![jstat -help 输出](/imgs/jvm/cli-tools/image-20240124233800123.png)

四段含义：

- **interval**：采样周期，单位毫秒，即查询间隔
- **count**：查询总次数
- **`-t`**：在输出前加一列 Timestamp，显示程序已运行的时间（秒）
- **`-h`**：周期性输出时，每多少行插入一个表头

### option 参数

**类装载相关：**

- `-class`：显示 ClassLoader 相关信息，类的装载、卸载数量、总空间、类装载所消耗的时间

**垃圾回收相关：**

- `-gc`：显示与 GC 相关的堆信息，包括 Eden、两个 Survivor、老年代、元空间的容量、已用空间、GC 时间合计
- `-gccapacity`：内容与 `-gc` 基本相同，但主要关注各区域使用到的最大、最小空间
- `-gcutil`：内容与 `-gc` 基本相同，但主要关注**已使用空间占总空间的百分比**
- `-gccause`：与 `-gcutil` 一样，但额外输出导致最后一次或当前正在发生的 GC 的原因
- `-gcnew`：新生代 GC 状况
- `-gcnewcapacity`：与 `-gcnew` 基本相同，关注最大、最小空间
- `-gcold`：老年代 GC 状况
- `-gcoldcapacity`：与 `-gcold` 基本相同，关注最大、最小空间
- `-gcpermcapacity`：永久代使用到的最大、最小空间（**JDK 8 起没有永久代，这一项已无意义**）

原稿在这几行里有三处笔误：`-geold` 应为 `-gcold`、`-printcomilation` 应为 `-printcompilation`、`-gcpermcapacity` 在 JDK 8+ 已无对象。实际支持哪些，以本机为准：

```bash
jstat -options
```

**JIT 相关：**

- `-compiler`：显示 JIT 编译器编译过的方法、耗时等信息
- `-printcompilation`：输出已经被 JIT 编译的方法

![jstat -printcompilation 输出被 JIT 编译的方法](/imgs/jvm/cli-tools/05535ab54962b8c8f82e5a944334c889.png)

### 实测：-gc

跑一个反复分配的进程（`-Xms60m -Xmx60m` 的 `GCTest`，每 20 次清一次列表），按秒采样：

<div class="run-result">
<p>运行结果</p>
<pre><code>$ jstat -gc 34380 1000 3
   S0C      S1C      S0U      S1U       EC       EU       OC       OU       MC     MU    CCSC   CCSU   YGC   YGCT  FGC  FGCT   CGC  CGCT    GCT
   0.0      0.0      0.0      0.0   25600.0  20480.0  35840.0      0.0      0.0    0.0    0.0    0.0     0  0.000    0 0.000     0 0.000  0.000
   0.0   2048.0      0.0   1824.1   32768.0      0.0  26624.0      0.0    384.0  171.5  128.0    8.7     1  0.002    0 0.000     0 0.000  0.002
   0.0   2048.0      0.0   1824.1   32768.0   1024.0  26624.0      0.0    384.0  171.5  128.0    8.7     1  0.002    0 0.000     0 0.000  0.002</code></pre>
</div>

![jstat -gc 输出与各列含义](/imgs/jvm/cli-tools/e0c655279debe912d9bddbbb95e9e543.png)

![-gc 各列的含义对照表](/imgs/jvm/cli-tools/fe96d77f2cfd12016971d566c3afd569.png)

列的含义：

| 列 | 含义 | 单位 |
| --- | --- | --- |
| `S0C` / `S1C` | 两个 Survivor 的容量 | KB |
| `S0U` / `S1U` | 两个 Survivor 已使用 | KB |
| `EC` / `EU` | Eden 容量 / 已用 | KB |
| `OC` / `OU` | 老年代容量 / 已用 | KB |
| `MC` / `MU` | 元空间容量 / 已用 | KB |
| `CCSC` / `CCSU` | 压缩类空间容量 / 已用 | KB |
| `YGC` / `YGCT` | 年轻代 GC 次数 / 总耗时 | 次 / 秒 |
| `FGC` / `FGCT` | Full GC 次数 / 总耗时 | 次 / 秒 |
| `CGC` / `CGCT` | 并发 GC 次数 / 总耗时（G1 的并发周期） | 次 / 秒 |
| `GCT` | 总 GC 耗时 | 秒 |

三点读法：

1. **`YGC` 增长而 `OU` 不增长** = 健康，对象在年轻代就死了。
2. **`OU` 阶梯上升且每次 Full GC 后回落不到原水平** = 有对象在变多，往泄漏方向查。
3. 第一行 `MC=0`、`CCSC=0` 是因为**进程刚启动，这几项计数器还没刷新**。同一进程下一秒就有了（`MC=384.0`、`MU=171.5`）。看到 0 不要以为元空间为空。

### 实测：-gcutil 与 -t

<div class="run-result">
<p>运行结果</p>
<pre><code>$ jstat -gcutil -t 7756 1000 3
Timestamp         S0     S1     E      O      M     CCS    YGC     YGCT    FGC    FGCT    CGC    CGCT       GCT
            6.5   0.00   0.00  56.00   0.00      -      -      0     0.000     0     0.000     0     0.000     0.000
            7.5   0.00   0.00  68.00   0.00      -      -      0     0.000     0     0.000     0     0.000     0.000
            8.5   0.00   0.00  76.00   0.00      -      -      0     0.000     0     0.000     0     0.000     0.000</code></pre>
</div>

`-gcutil` 全是百分比，一眼就能看出 Eden 在涨而老年代没动。`Timestamp` 是 6.5、7.5、8.5，说明这三次采样发生在进程启动后 6.5 秒到 8.5 秒之间。

注意 `M` 和 `CCS` 两列这里是 `-`：进程刚启动、元空间计数器未就绪时会这样显示，改用 `-gc` 看到的是 0。**看到 `-` 不等于没有元空间。**

![jstat -gcutil 的百分比视图](/imgs/jvm/cli-tools/f59eb79327943d8b66f2a225d660397b.png)

### 实测：-gccause

<div class="run-result">
<p>运行结果</p>
<pre><code>$ jstat -gccause 34380
  S0     S1     E      O      M     CCS    YGC   YGCT  FGC  FGCT   CGC  CGCT     GCT   LGCC                  GCC
  0.00  89.07   3.12   0.00  44.66   6.80     1  0.002    0 0.000     0 0.000   0.002  G1 Evacuation Pause   No GC</code></pre>
</div>

`LGCC` 是最后一次 GC 的原因，`GCC` 是当前正在发生的 GC 原因。这里 `G1 Evacuation Pause` 就是前面讲过的年轻代回收（Evacuation 是 G1 对"复制存活对象"的叫法），`GCC` 为 `No GC` 说明此刻没有 GC 在跑。

这一列的价值在于：**同样是"GC 频繁"，原因可能完全不同**。`Allocation Failure` 是正常的分配触发；`GCLocker Initiated GC` 是 JNI 临界区导致的；`System.gc()` 是代码里有人显式调用；`Metadata GC Threshold` 是元空间快满了。处理方式完全不一样。

![jstat -gccause 输出（多出最后一列原因）](/imgs/jvm/cli-tools/19af46d30f144e1fb8f29e592c79b714.png)

### 两条经验

原稿给了两条经验，都值得背下来。

**第一条：用 GC 时间占比判断堆压力。**

> 比较 Java 进程的启动时间以及总 GC 时间（GCT 列），或者两次测量的间隔时间以及总 GC 时间的增量，来得出 GC 时间占运行时间的比例。
>
> - 如果该比例超过 20%，说明目前堆的压力较大
> - 如果该比例超过 90%，说明堆里几乎没有可用空间，随时都可能抛出 OOM

用上面的实测算一遍：进程运行 8.5 秒，`GCT=0.002` 秒，占比 0.02%，堆压力极小。如果 `GCT` 是 2 秒、运行 10 秒，占比 20%，那就是另一个故事了。

**第二条：用 OU 最小值判断内存泄漏。**

> 1. 在长时间运行的 Java 程序中，运行 jstat 连续获取多行性能数据，取这几行数据中 `OU`（已占用老年代内存）的最小值。
> 2. 每隔一段较长的时间重复一次，获得多组 `OU` 最小值。如果这些值呈上涨趋势，说明老年代内存使用量在不断上涨，意味着无法回收的对象在不断增加，很可能存在内存泄漏。

为什么取**最小值**而不是平均值？因为 GC 后的值才是"活着的那部分"。GC 前的值混着垃圾，噪声太大。取最小值等于取"GC 刚结束"的状态，这条曲线向上走，就是存活集在涨。

`jstat` 的一行输出里，最有信息量的往往是这两个：`OU` 的最小值序列、`GCT` 的增量。其他列是给这两列做注解的。

## jinfo：看和改参数

### 基本情况

`jinfo`（Configuration Info for Java）：**查看虚拟机配置参数信息，也可用于调整虚拟机的配置参数**。

原稿的动机很实在：很多时候应用不会指定所有参数，开发人员不知道某个参数的默认值是多少，查文档很费劲——`jinfo` 可以直接告诉你**当前值**。

![jinfo 命令的基本用法](/imgs/jvm/cli-tools/image-20240122164138114.png)

### 基本语法

```bash
# Java 进程 ID 必须要加上
jinfo [options] pid
```

| 选项 | 说明 |
| --- | --- |
| 无选项 | 输出全部参数和系统属性 |
| `-flag name` | 输出对应名称的参数 |
| `-flag [+-] name` | 开启或关闭对应名称的参数，只有标记为 `manageable` 的参数才可以动态修改 |
| `-flag name=value` | 设定对应名称的参数 |
| `-flags` | 输出全部参数 |
| `-sysprops` | 输出系统属性 |

### 查看

```bash
jinfo -sysprops PID   # 查看由 System.getProperties() 取得的参数
jinfo -flags PID      # 查看曾经赋过值的一些参数
jinfo -flag 具体参数 PID  # 查看某个具体参数的值
```

本机实测：

<div class="run-result">
<p>运行结果</p>
<pre><code>$ jinfo -flags 7756
VM Flags:
-XX:CICompilerCount=12 -XX:ConcGCThreads=4 -XX:G1ConcRefinementThreads=15
-XX:G1HeapRegionSize=1048576 -XX:GCDrainStackTargetSize=64 -XX:InitialHeapSize=62914560
-XX:MarkStackSize=4194304 -XX:MaxHeapSize=62914560 -XX:MaxNewSize=37748736
-XX:NonNMethodCodeHeapSize=7602480 -XX:NonProfiledCodeHeapSize=122027880
-XX:ProfiledCodeHeapSize=122027880 -XX:ReservedCodeCacheSize=251658240
-XX:+SegmentedCodeCache -XX:SoftMaxHeapSize=62914560 -XX:SurvivorRatio=8
-XX:+UseCompressedClassPointers -XX:+UseCompressedOops -XX:+UseG1GC
-XX:-UseLargePagesIndividualAllocation

$ jinfo -flag MaxHeapSize 7756
-XX:MaxHeapSize=62914560</code></pre>
</div>

这份清单信息量很大：

- `InitialHeapSize` 和 `MaxHeapSize` 都是 `62914560`，说明启动时给了 `-Xms60m -Xmx60m`
- 有 `UseG1GC`，没有 `UseParallelGC`，收集器一目了然
- `G1HeapRegionSize=1048576` 即 1MB，是 60MB 堆按 2048 个 Region 的目标算出来的
- `SegmentedCodeCache` 开启，CodeCache 分三段，第一组讲过
- `SurvivorRatio=8` 在里面，但前面实测过 Eden:Survivor 实际是 16:1，**参数在、行为不一定在**

### 修改

```bash
# Boolean 型
jinfo -flag [+|-] 具体参数 PID

# 非 Boolean 型
jinfo -flag 具体参数=具体参数值 PID
```

![jinfo 动态修改参数的限制](/imgs/jvm/cli-tools/v2-730acaa13ffc610d1ad9c2b7d251b237_720w.webp)

原稿在这里的判断很克制：

> jinfo 不仅可以查看运行时某一个参数的实际取值，甚至可以在运行时修改部分参数，并使之立即生效。但是，并非所有参数都支持动态修改。参数只有被标记为 `manageable` 的 flag 可以被实时修改。其实，这个修改能力是极其有限的。

哪些是 `manageable`？在 `PrintFlagsFinal` 的输出里有一列 `{manageable}` 标记，比如 `PrintGC`、`HeapDumpOnOutOfMemoryError`、`GCHeapFreeLimit` 这一类。**堆大小、收集器、Region 大小都不是 manageable**，改不了。

### 三个相关的启动参数

```bash
java -XX:+PrintFlagsInitial    # 所有 JVM 参数的初始值
java -XX:+PrintFlagsFinal      # 所有 JVM 参数的最终值
java -XX:+PrintCommandLineFlags # 已被用户或 JVM 设置过的详细的 XX 参数名称和值
```

这三者的关系是：`Initial` 是出厂默认，`Final` 是经过人体工程学计算后的实际值，`CommandLineFlags` 只列被显式设置或被自动调整过的那些。查"为什么这台机器的堆是 8G"，用第三个最短。

## 结论

- 三个命令分工清楚：`jps` 找进程，`jstat` 看趋势，`jinfo` 看当前配置。都依赖 `UsePerfData`，关了就没有。
- `jstat` 是唯一能连续采样的命令行工具，`interval` + `-t` 是常用组合。
- 读 `jstat` 只需要盯两处：`GCT` 占运行时间的比例（20% 警戒、90% 危险），`OU` 最小值序列的走向（判断泄漏）。
- 刚启动时 `MC`/`CCSC` 可能为 0 或 `-`，不是元空间为空。
- `jinfo` 的修改能力极其有限，只有 `manageable` 参数能改，别指望线上救火。

下一篇讲另外四个：`jmap`、`jhat`、`jstack`、`jcmd`，以及 `jstatd`。它们涉及 dump 和栈，侵入性比这一篇的三个高一档。
