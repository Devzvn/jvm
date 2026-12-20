---
title: 命令行工具（二）：jmap、jstack、jcmd 与 jhat
section: 监控与调优
order: 40
description: 取堆快照、打印线程栈、一条命令顶四个工具，以及 jhat 和 jmap -heap 都已被移除之后的替代路径。
published: false
---

上一篇的三个命令都是"看"。这一篇的四个命令都带一点"取"的意味：`jmap` 取堆快照，`jstack` 取线程快照，`jcmd` 什么都能取，`jhat` 曾经用来读快照。

它们比 `jstat` 危险一档：**快照要靠安全点**，取堆快照会让所有线程停住。所以这一篇里的命令，在生产上要挑时间用。

## jmap：导出堆快照与堆统计

### 基本情况

`jmap`（JVM Memory Map）：一方面获取 **dump 文件**（堆转储快照文件，二进制），另一方面获取目标进程的内存相关信息，包括堆各区域的使用情况、堆中对象的统计信息、类加载信息等。

```bash
jmap -help
```

![jmap 的帮助信息](/imgs/jvm/cli-tools/v2-730acaa13ffc610d1ad9c2b7d251b237_720w.webp)

### 先说一个版本事实

原稿列了 7 个选项：`-dump`、`-finalizerinfo`、`-heap`、`-histo`、`-permstat`、`-F`、`-j<flag>`。**今天只剩 4 个**。本机实测：

<div class="run-result">
<p>运行结果</p>
<pre><code>$ jmap -help
Usage:
    jmap -clstats &lt;pid&gt;
        to connect to running process and print class loader statistics
    jmap -finalizerinfo &lt;pid&gt;
        to connect to running process and print information on objects awaiting finalization
    jmap -histo[:[&lt;histo-options&gt;]] &lt;pid&gt;
        to connect to running process and print histogram of java object heap
    jmap -dump:&lt;dump-options&gt; &lt;pid&gt;
        to connect to running process and dump java heap
    jmap -? -h --help
        to print this help message</code></pre>
</div>

对照原稿的清单：

| 原稿选项 | JDK 17 现状 | 说明 |
| --- | --- | --- |
| `-dump` | 在 | 生成堆快照 |
| `-histo` | 在 | 对象统计 |
| `-finalizerinfo` | 在 | F-Queue 中等待 finalize 的对象 |
| `-clstats` | 新增 | 代替 `-permstat`，按 ClassLoader 统计 |
| `-permstat` | **已移除** | 永久代没了，统计对象换成元空间与类加载器 |
| `-heap` | **已移除** | 见下 |
| `-F` | **已移除** | 强制 dump 的逃生门没了 |

`-heap` 的实际表现：

<div class="run-result">
<p>运行结果</p>
<pre><code>$ jmap -heap 34380
Error: -heap option used
Cannot connect to core dump or remote debug server. Use jhsdb jmap instead</code></pre>
</div>

报错信息让你改用 `jhsdb jmap`。在 Windows 上这条路也走不通：

<div class="run-result">
<p>运行结果</p>
<pre><code>$ jhsdb jmap --heap --pid 34380
Attaching to process ID 34380, please wait...
Error attaching to process: Windbg Error: WaitForEvent failed! (hr: 0x80070057)</code></pre>
</div>

`jhsdb` 依赖调试器（Windows 要 Windbg、Linux 要 ptrace 权限），容器和普通用户都很难满足。**所以想看堆分区信息，正确做法是用 `jcmd GC.heap_info`**，下一篇的 `jcmd` 会给出实测输出。这是本节最实用的一条替换关系：`jmap -heap` → `jcmd GC.heap_info`。

### 使用 1：导出内存映像文件

这是 `jmap` 最常用的功能：把堆中对象导出成一个文件。

Heap Dump 又叫堆转储文件，是 Java 进程在某个时间点的内存快照。触发时会保存：

- **All Objects**：Class、字段、基本类型值、引用
- **All Classes**：ClassLoader、类名、父类、静态字段
- **Garbage Collection Roots**：JVM 认定为可达的对象
- **Thread Stacks and Local Variables**：快照时刻各线程的调用栈，以及每帧的局部对象

三点说明：

1. **通常在写 Heap Dump 前会触发一次 Full GC**，所以 dump 文件里保存的是 Full GC 后留下的对象信息。这就是为什么 `-histo:live` 和 `-dump:live` 都能"顺手"让老年代降下来——它们触发了 Full GC。
2. 生成 dump 比较耗时，大内存镜像需要等更久，文件大小可以接近堆大小。
3. 两种取法：

```bash
# 手动
jmap -dump:format=b,file=<filename.hprof> <pid>
jmap -dump:live,format=b,file=<filename.hprof> <pid>

# 自动：OOM 时自己 dump
-XX:+HeapDumpOnOutOfMemoryError
-XX:HeapDumpPath=<filename.hprof>
```

自动这条路才是一线该配的。原因原稿说得很准：

> 当程序发生 OOM 退出系统时，一些瞬时信息都随着程序的终止而消失，而重现 OOM 问题往往比较困难或者耗时。此时若能在 OOM 时自动导出 dump 文件就显得十分迫切。

一个组合例子（限 100MB 堆，OOM 时落到 D 盘）：

```bash
-Xmx100m -XX:+HeapDumpOnOutOfMemoryError -XX:HeapDumpPath=D:\m.hprof
```

`-dump` 在 JDK 17 还多了两个实用参数：`gz=<1-9>` 压缩（1 最快、9 最强），以及 `all`（默认，dump 所有对象）。`live` 与 `all` 同时给时 `live` 优先。

### 使用 2：显示堆内存相关信息

```bash
jmap -heap PID     # JDK 17 已移除，改 jcmd GC.heap_info
jmap -histo PID    # 对象直方图
```

<div class="run-result">
<p>运行结果</p>
<pre><code>$ jmap -histo 34380 | head -8
 num     #instances         #bytes  class name (module)
-------------------------------------------------------
   1:          2475       27609272  [B (java.base@17.0.17)
   2:           146         651992  [I (java.base@17.0.17)
   3:           136         142360  [C (java.base@17.0.17)
   4:           540          66536  java.lang.Class (java.base@17.0.17)
   5:           831          58616  [Ljava.lang.Object; (java.base@17.0.17)
   6:          2123          50952  java.lang.String (java.base@17.0.17)</code></pre>
</div>

这张表读三件事：

- **`[B` 是 `byte[]`**，2475 个实例共 27.6MB，占了绝大部分。这个进程就是在反复分配 100KB 的 `byte[]`，一眼对上。
- **`[I` 是 `int[]`、`[C` 是 `char[]`、`[Ljava.lang.Object;` 是 `Object[]`**。JVM 的类型签名在这里直接露出来了，和第一组讲描述符时的规则一致。
- 括号里的 `java.base@17.0.17` 是模块名，JDK 9 之后才有。

`-histo` 是**排查"谁占了内存"最快的手段**，因为它不需要 dump 文件、不需要 MAT，一秒出结果。缺点是只有类的聚合，没有引用关系——想知道"谁引用着这 2475 个 byte[]"，还得 dump。

`-histo:live` 只统计存活对象，代价是触发一次 Full GC。**在生产上对几十 GB 的堆执行 `-histo:live`，等于制造一次秒级停顿**，慎用。

### 使用 3：其他作用

```bash
jmap -clstats PID        # 按 ClassLoader 统计（原 -permstat）
jmap -finalizerinfo PID  # 查看堆积在 finalizer 队列中的对象
```

`-clstats` 是老 `-permstat` 的替代品。原稿说 `-permstat` "仅 Linux/Solaris 平台有效"，在 JDK 17 上这条已经作废——选项本身没了，`-clstats` 跨平台可用。

### 一个小结：为什么 dump 必须停世界

原稿这段小结讲的是 `jmap` 的固有代价，值得完整保留：

> 由于 jmap 将访问堆中的所有对象，为了保证在此过程中不被应用线程干扰，jmap 需要借助安全点机制，让所有线程停留在不改变堆中数据的状态。也就是说，由 jmap 导出的堆快照必定是安全点位置的。这可能导致基于该堆快照的分析结果存在偏差。
>
> 举个例子，假设在编译生成的机器码中，某些对象的生命周期在两个安全点之间，那么 `:live` 选项将无法探知到这些对象。
>
> 另外，如果某个线程长时间无法跑到安全点，jmap 将一直等下去。与前面讲得 jstat 则不同，垃圾回收器会主动将 jstat 所需要的摘要数据保存至固定位置中，而 jstat 只需直接读取即可。

三句话三个结论：

1. **快照有偏差**：它是安全点时刻的切片，不是精确的瞬时值。
2. **`:live` 会漏对象**：生命周期完全落在两个安全点之间的对象，可能被判定为不可达。
3. **`jmap` 会无限等**：线程长期不到安全点（比如大量计数循环且关了 `UseCountedLoopSafepoints`），`jmap` 就一直挂着。这一点和 `jstat` 完全不同——`jstat` 读的是现成计数器，不等任何人。

这也是"监控"与"分析"的成本差：`jstat` 几乎免费，`jmap` 要停世界。

## jhat：曾经的自带堆分析工具

### 基本情况

`jhat`（JVM Heap Analysis Tool）：与 `jmap` 搭配使用，用于分析 `jmap` 生成的 Heap Dump 文件。它内置一个微型 HTTP/HTML 服务器，生成分析结果后可以在浏览器里查看，端口 7000，即 `http://localhost:7000/`。

**这个工具在 JDK 9 已被删除**，官方建议用 VisualVM 代替。原稿自己也标了这一点。

它的选项（历史）：

```text
-stack false|true          关闭|打开对象分配调用栈跟踪
-refs false|true           关闭|打开对象引用跟踪
-port port-number          设置 HTTP 端口，默认 7000
-exclude exclude-file      执行对象查询时需要排除的数据成员列表文件
-baseline exclude-file     指定一个基准堆转储
-debug int                 设置 debug 级别
-version                   显示版本信息后退出
-j<flag>                   传入启动参数，如 -j -Xmx512m
```

今天读 jhat 只有一个意义：**理解"堆分析工具到底在算什么东西"**。`-refs` 打开引用跟踪、`-baseline` 用两个快照做 diff，这两个思路在 MAT 里都还在，只是界面换成了桌面应用。

替代关系：

| 想做的事 | 原路径 | 今天 |
| --- | --- | --- |
| 打开 dump 看对象 | `jhat` | MAT、VisualVM |
| 对象直方图 | `jhat` 的类视图 | `jmap -histo`、`jcmd GC.class_histogram` |
| 两个快照对比 | `jhat -baseline` | MAT 的 Compare Basket |

## jstack：打印线程快照

### 基本情况

`jstack`（JVM Stack Trace）：生成虚拟机指定进程当前时刻的**线程快照**。线程快照就是当前虚拟机内指定进程的每一条线程正在执行的方法堆栈的集合。

作用：定位线程长时间停顿的原因，如**线程间死锁、死循环、请求外部资源导致的长时间等待**。这些都是线程长时间停顿的常见原因，出现停顿时就用 `jstack` 看各个线程的调用堆栈。

原稿列了在 Thread Dump 中要留意的几行描述：

- 死锁，Deadlock（重点关注）
- 等待资源，Waiting on condition（重点关注）
- 等待获取监视器，Waiting on monitor entry（重点关注）
- 阻塞，Blocked（重点关注）
- 执行中，Runnable
- 暂停，Suspended
- 对象等待中，Object.wait() 或 TIMED_WAITING
- 停止，Parked

这里要分清两件事，否则很容易在面试里说错：

**Java 线程状态只有 6 种**：`NEW`、`RUNNABLE`、`BLOCKED`、`WAITING`、`TIMED_WAITING`、`TERMINATED`。`jstack` 每段里的 `java.lang.Thread.State: xxx` 就是这 6 种之一。

**上面那串 `waiting on condition`、`waiting to lock`、`parking to wait for` 是 jstack 的行内描述**，不是线程状态。它们由虚拟机在打印时附加，信息量比状态本身更大——同是 `WAITING`，`Object.wait()` 和 `LockSupport.park()` 的成因完全不同。第五组的执行引擎篇讲过监视器与 `park` 的关系，这里正好用上。

### 基本语法

![jstack 的选项说明](/imgs/jvm/cli-tools/v2-19c9ac04cd0a25dc932a5e9670226df0_720w.webp)

```bash
jstack option PID
```

option：

- `-F`：当正常输出的请求不被响应时，强制输出线程堆栈
- `-l`：除堆栈外，显示关于锁的附加信息
- `-m`：如果调用到本地方法，可以显示 C/C++ 的堆栈
- `-h`：帮助

远程用需要在目标进程启动参数里加 JMX 相关配置：

```text
-Djava.rmi.server.hostname="hostname"
-Dcom.sun.management.jmxremote
-Dcom.sun.management.jmxremote.port=8888
-Dcom.sun.management.jmxremote.authenticate=false
-Dcom.sun.management.jmxremote.ssl=false
```

注意这两个 `false`——`authenticate=false` 且 `ssl=false` 等于**把 JMX 端口裸奔在网络上**。8888 端口一旦对公网开放，任何人都能连上来 dump 你的堆、执行 GC。生产环境要么加认证，要么只监听 127.0.0.1 走隧道。

### 实测：一个死锁

两把锁交叉持有，`t1` 拿 A 等 B，`t2` 拿 B 等 A：

```java
public class DeadLockTest {
    private static final Object A = new Object();
    private static final Object B = new Object();

    public static void main(String[] args) {
        new Thread(() -> {
            synchronized (A) {
                sleep(100);
                synchronized (B) { System.out.println("t1"); }
            }
        }, "t1-holds-A").start();
        new Thread(() -> {
            synchronized (B) {
                sleep(100);
                synchronized (A) { System.out.println("t2"); }
            }
        }, "t2-holds-B").start();
    }

    private static void sleep(long ms) {
        try { Thread.sleep(ms); } catch (InterruptedException e) { Thread.currentThread().interrupt(); }
    }
}
```

`jstack` 直接把它点出来：

<div class="run-result">
<p>运行结果</p>
<pre><code>$ jstack 21916
Found one Java-level deadlock:
=============================
"t1-holds-A":
  waiting to lock monitor 0x00000192642cec10 (object 0x0000000622943328, a java.lang.Object),
  which is held by "t2-holds-B"

"t2-holds-B":
  waiting to lock monitor 0x00000192641a9de0 (object 0x0000000622943318, a java.lang.Object),
  which is held by "t1-holds-A"

Java stack information for the threads listed above:
===================================================
"t1-holds-A":
	at DeadLockTest.lambda$main$0(DeadLockTest.java:9)
	- waiting to lock &lt;0x0000000622943328&gt; (a java.lang.Object)
	- locked &lt;0x0000000622943318&gt; (a java.lang.Object)
	at DeadLockTest$$Lambda$1/0x0000019224000a00.run(Unknown Source)
	at java.lang.Thread.run(java.base@17.0.17/Thread.java:842)
"t2-holds-B":
	at DeadLockTest.lambda$main$1(DeadLockTest.java:15)
	- waiting to lock &lt;0x0000000622943318&gt; (a java.lang.Object)
	- locked &lt;0x0000000622943328&gt; (a java.lang.Object)

Found 1 deadlock.</code></pre>
</div>

这段输出里有几处能直接对上前面几组的知识：

- **`waiting to lock monitor 0x...`** —— 监视器对象有地址，对应对象头里的 Mark Word 指向的 ObjectMonitor。第四组讲对象布局时说过，这里看到了它的运行时形态。
- **`locked <0x...>` / `waiting to lock <0x...>`** —— 同一线程既有已持有的锁，又有在等的锁，这就是死锁的判定依据。虚拟机自己算出了环，所以能直接告诉你 `Found 1 deadlock`。
- **`Thread.run(java.base@17.0.17/Thread.java:842)`** —— 带模块名的帧格式，JDK 9 之后才有。
- **`DeadLockTest$$Lambda$1/0x0000019224000a00.run(Unknown Source)`** —— lambda 被编译成隐藏类，类名里有地址，所以是 `Unknown Source`（没有行号表）。

**判死锁不需要 `jstack -l`，普通 `jstack` 就会报。** `-l` 追加的是每个线程持有的 `Locked ownable synchronizers`（AQS 那类锁），`synchronized` 的死锁不加也能看出来。第五组讲过：`synchronized` 走 monitor，`ReentrantLock` 走 AQS + `park`，后者在 `jstack` 里是 `parking to wait for`，`-l` 才能看清持有者。

`-F` 是逃生门：目标进程对 attach 无响应时强制打印。但 `-F` 拿到的栈可能不完整（它不经过安全点协商），只在没办法时用。

## jcmd：一条命令顶四个

### 基本情况

JDK 1.7 之后新增的 `jcmd` 是**多功能工具**，能实现除 `jstat` 之外前面所有命令的功能：导出堆、查内存使用、列 Java 进程、导出线程信息、执行 GC、看运行时间。

官方也推荐用 `jcmd` 代替 `jmap`。

### 基本语法

```bash
jcmd -l              # 列出所有 JVM 进程
jcmd PID help        # 列出该进程支持的所有命令
jcmd PID 具体命令     # 执行
```

实测：

<div class="run-result">
<p>运行结果</p>
<pre><code>$ jcmd -l
8872 jdk.jcmd/sun.tools.jcmd.JCmd -l
34380 GCTest

$ jcmd 34380 help
34380:
The following commands are available:
Compiler.CodeHeap_Analytics
Compiler.codecache
Compiler.codelist
Compiler.directives_add
...
GC.class_histogram
GC.finalizer_info
GC.heap_dump
GC.heap_info
...</code></pre>
</div>

原稿列了一份值得探索的命令清单，这里按用途重排，并标注最常用的几条：

**编译器 / CodeCache：**

```text
Compiler.CodeHeap_Analytics    CodeCache 分段统计
Compiler.codecache             CodeCache 概况
Compiler.codelist              列出被编译的方法
Compiler.queue                 编译队列
Compiler.directives_*          编译指令（CompileCommand）的增删查
```

**GC / 堆：**

```text
GC.class_histogram             ≈ jmap -histo
GC.class_stats                 类的详细统计（需 UnlockDiagnosticVMOptions）
GC.finalizer_info              ≈ jmap -finalizerinfo
GC.heap_dump                   ≈ jmap -dump
GC.heap_info                   ≈ jmap -heap（替代品）
GC.run                         触发一次 System.gc()
GC.run_finalization            触发 finalization
```

**VM 信息：**

```text
VM.class_hierarchy            类继承树
VM.classloader_stats          ≈ jmap -clstats
VM.classloaders               类加载器树
VM.command_line               启动命令行
VM.dynlibs                    加载的动态库
VM.flags                      ≈ jinfo -flags
VM.info                       运行环境汇总
VM.log                        查看/配置统一日志
VM.metaspace                  元空间明细
VM.native_memory              NMT（需 -XX:NativeMemoryTracking）
VM.system_properties          ≈ jinfo -sysprops
VM.systemdictionary
VM.uptime                     运行时长
VM.version                    版本
VM.stringtable / VM.symboltable  字符串表、符号表
VM.print_touched_methods
VM.set_flag                   运行时改 flag（≈ jinfo -flag name=value）
VM.unlock_commercial_features
```

最值得记住的是 `GC.heap_info`，因为它补上了 `jmap -heap` 被移除后的空缺：

<div class="run-result">
<p>运行结果</p>
<pre><code>$ jcmd 34380 GC.heap_info
34380:
 garbage-first heap   total 61440K, used 17560K [0x00000000fc400000, 0x0000000100000000)
  region size 1024K, 18 young (18432K), 2 survivors (2048K)
 Metaspace       used 173K, committed 384K, reserved 1114112K
  class space    used 8K, committed 128K, reserved 1048576K</code></pre>
</div>

这段输出比 `jmap -heap` 更适合 G1，因为它给的是**Region 口径**：

- `total 61440K, used 17560K`：堆总量 60MB，已用约 17MB
- `region size 1024K`：每个 Region 1MB，对应前面 `jinfo` 里的 `G1HeapRegionSize=1048576`
- `18 young (18432K), 2 survivors (2048K)`：18 个年轻代 Region，其中 2 个是 Survivor
- `Metaspace used 173K, committed 384K, reserved 1114112K`：元空间已用 173K，已提交 384K，**保留 1GB**——保留不等于占用，这是元空间最容易被误读的一列

`jcmd` 的另一个好处是**它是唯一能对容器友好的工具**。`jcmd` 走 attach 机制，配合 `-XX:+StartAttachListener` 可以在容器里稳定工作，而 `jmap` 的部分选项在受限环境会直接失败（前面 `jhsdb` 那段就是例子）。

## jstatd：远程监控的代理

前面所有命令默认只监控本机。要远程，得在目标机起 `jstatd`：

- `jstatd` 是一个 **RMI 服务端程序**，作用相当于代理服务器，建立本地计算机与远程监控工具的通信
- `jstatd` 服务器将本机的 Java 应用程序信息传递到远程计算机

![jstatd 的工作方式：远程主机上的 RMI 服务端](/imgs/jvm/cli-tools/image-20240201174036345.png)

配好之后，`jps <host>[:port]`、`jstat ... <vmid>@<host>` 才能跨机器用。

安全上重申一次：**jstatd 无认证**。现实中更常见的做法是 SSH 隧道（`ssh -L 7000:localhost:7000 host`）或者直接上 JMX + TLS + 认证。云上还多一层：安全组只放行跳板机。

## 结论

- `jmap` 在 JDK 17 只剩 4 个选项：`-dump`、`-histo`、`-clstats`、`-finalizerinfo`。`-heap`、`-permstat`、`-F` 都没了。
- `jmap -heap` 的替代是 `jcmd GC.heap_info`，`jhsdb` 在 Windows 上基本不可用。
- dump 必停世界：快照有偏差、`:live` 会漏对象、线程不到安全点会一直等。
- `jstack` 判死锁不需要 `-l`；`Thread.State` 只有 6 种，剩下的都是行内描述。
- `jcmd` 是今天最该优先记的命令，一条顶四个，还能给 G1 的 Region 级信息。
- `jstatd` 和裸 JMX 都不要暴露在公网。

下一篇进图形界面：JConsole 和 VisualVM，以及一个容易被忽略的问题——VisualVM 上那五种线程颜色，到底对应什么。
