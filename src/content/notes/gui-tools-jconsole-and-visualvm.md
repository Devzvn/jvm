---
title: GUI 工具（一）：jConsole 与 VisualVM
section: 监控与调优
order: 41
description: 图形工具补上了命令行的三个短板；顺带把 VisualVM 上那五种线程颜色讲清楚——运行、休眠、等待、驻留、监视到底差在哪。
published: false
---

命令行能拿到数据，但有三个绕不过去的短板。原稿把它们列得很清楚：

- 无法获取方法级别的分析数据，如方法间的调用关系、各方法的调用次数和调用时间（这对定位应用性能瓶颈至关重要）
- 要求用户登录到目标 Java 应用所在的宿主机上，使用起来不方便
- 分析数据通过终端输出，结果展示不够直观

第一条是能力问题，后两条是体验问题。图形工具解决的就是这三条：**方法级数据、远程接入、可视化**。

![GUI 工具全景：JDK 自带的 jConsole、VisualVM、JMC，以及第三方的 MAT、JProfiler、Arthas、Btrace](/imgs/jvm/gui-tools/cfe788b6fc99904afbe008b778a59fac.jpeg)

## 工具清单

**JDK 自带：**

| 工具 | 位置 | 定位 |
| --- | --- | --- |
| jconsole | `jdk\bin\jconsole.exe` | 可视化监视：运行概况、堆信息、元空间、类加载 |
| Visual VM | `jdk\bin\jvisualvm.exe`，也可单独安装 | 多合一：命令行工具的图形外壳 + 抽样 + 插件 |
| JMC | 需单独下载 | Java Mission Control，内置 JFR，能以极低开销采集 |

**第三方：**

| 工具 | 说明 |
| --- | --- |
| MAT | 基于 Eclipse 的堆分析工具，查内存泄漏、降内存消耗；可作 Eclipse 插件，也可单独安装 |
| JProfiler | 商业软件，收费，功能强大；可单独安装后集成到 IDEA |
| Arthas | 阿里开源的 Java 诊断工具，深受开发者喜爱 |
| Btrace | 运行时追踪工具，可在不停机的情况下跟踪方法调用、构造函数和系统内存 |

这一篇讲前两个（jConsole、VisualVM），下一篇讲 MAT，再下一篇讲 JProfiler、Arthas、JMC。

先记住一个判断：**JDK 自带工具解决"看得到"，第三方工具解决"看得深"**。前者不侵入、零部署，后者要么改字节码（Arthas、JProfiler 的 Instrumentation 模式），要么要 dump 文件（MAT）。

## jConsole

### 基本情况

- 从 Java 5 开始，是 JDK 中自带的 Java 监控和管理控制台
- 用于对 JVM 中内存、线程和类等的监控，是一个基于 **JMX**（Java Management Extensions）的 GUI 性能监控工具

"基于 JMX"这几个字是关键：jConsole 是一个 JMX 客户端，它看到的每个数字都来自目标进程注册的 MBean。所以它有两个直接后果：**能连的地方就能用**（本地、远程、自定义连接器），**看不到的地方就是没有暴露成 MBean 的地方**（比如方法级耗时）。

### 启动

两种方式：

- `jdk/bin` 下双击 `jconsole.exe`
- 命令行输入 `jconsole`

### 三种连接方式

- **Local**：连接一个正在本地系统运行的 JVM，并且执行程序和 jConsole 需要是同一个用户。jConsole 使用文件系统的授权通过 RMI 连接器连接到平台的 MBean 服务器。**这种从本地连接的监控能力只有 Sun 的 JDK 具有。**
- **Remote**：通过 RMI 连接器连接到 JMX 代理，URL 形如 `service:jmx:rmi:///jndi/rmi://hostName:portNum/jmxrmi`。为建立连接，需要在环境变量中设置 `mx.remote.credentials` 来指定用户名和密码，从而进行授权。
- **Advanced**：使用一个特殊的 URL 连接 JMX 代理。一般用于自己定制的连接器，或者 JDK 1.4 时代实现了 JMX 与 JMX Remote 的应用。

Local 那一条的"只有 Sun 的 JDK 具有"值得解释：它靠的是 `/tmp/hsperfdata_<user>/<pid>` 这类**同用户可读的本地文件**做授权，不是网络协议。所以同一个用户能连，换个用户就连不上，容器里换个 UID 也一样。这也是 `-XX:-UsePerfData` 会让 jConsole 连不上的原因——文件没了。

### 主要作用

监控内存、监控线程、监控死锁、类加载与虚拟机信息。

### 演示

下面五张图来自 JDK 8 环境（图中虚拟机是 `25.281-b09`，即 JDK 8u281），正好可以当版本对照看——注意老年代显示为 `PS Old Gen`，说明当时默认还是 Parallel。

![jConsole 概览页的四条曲线：堆内存使用量、线程数、已加载类数、CPU 占用率](/imgs/jvm/gui-tools/d9e4fe1d326d62f0df5935ed7ea5eeb4.png)

概览页的价值在于"四张图放一起"。单看堆内存在涨不算问题，**堆在涨、线程数在涨、CPU 在涨**同时出现，才说明有东西在累积并消耗 CPU。这也是第一篇讲的"并发数"和"内存占用"两个指标第一次同时出现在一个界面上。

![内存页：可切换堆各分区、非堆、Metaspace、Code Cache、压缩类空间，右上角有「执行 GC(G)」](/imgs/jvm/gui-tools/a9178c683e7c1ce6802d60bb940b90a6.png)

这张图里有两个细节：

- 下拉框能选 `堆内存 "PS Old Gen"`、`非堆内存 "PS Eden Space"`、`Metaspace`、`Code Cache`、`Compressed Class Space`——**这就是第四组讲的运行时数据区在工具里的样子**，一一对应。
- 右上角有个 **「执行 GC(G)」** 按钮。它会发一个 `System.gc()` 请求。在生产上点它等于人为制造一次 Full GC，**只在测试环境用**。

图下方还有一行"GC 时间：PS MarkSweep 上的 0.024 秒（1 收集）"——`PS MarkSweep` 就是 Serial Old 在 Parallel 体系里的名字，也就是 CMS 失败时的后备收集器。第一组讲收集器名字时提过：**日志和界面里的收集器名字，和参数名不是一回事**。

![概览页下方的线程列表，以及左下角的「检测死锁」按钮](/imgs/jvm/gui-tools/10e57a253c0b264e5f1495ff17649903.png)

这张图值得停一下。线程列表里有 `main`、`Reference Handler`、`Finalizer`、`Signal Dispatcher`、`Attach Listener`、`RMI TCP Accept-0`、`JMX server connection timeout 16` 等等——**这些都不是业务线程**，是虚拟机自己的守护线程。排查"线程数为什么这么多"时，第一件事就是把这类线程减掉。

`Finalizer` 那一行尤其值得注意：它有且只有一个线程，说明 `finalize()` 是**单线程串行**执行的。第六组讲过，只要有人在 `finalize()` 里阻塞，整个 F-Queue 就堵住，对象回收跟着停。

左下角的 **「检测死锁」** 按钮等价于 `jstack` 的死锁分析，点一下就能看到环。

![类页：已加载类数的曲线与当前值](/imgs/jvm/gui-tools/6e4993818f58f50e89d9200e2a576058.png)

类加载曲线在两类场景下最有用：**动态生成类**（CGLIB、字节码增强、脚本引擎）和**类加载器泄漏**（热部署后旧的 ClassLoader 没被回收）。前者看"已加载类数"持续上涨，后者看"已卸载类总数"一直是 0。

![VM 概要页：连接信息、线程与类统计、堆与提交内存、收集器、操作系统、VM 参数、类路径](/imgs/jvm/gui-tools/09a94d6558bf74b3fa6302277454b8a4.png)

这一页信息密度最高，是"这台机器到底是什么配置"的完整答案：

- **虚拟机**：`Java HotSpot(TM) 64-Bit Server VM 版本 25.281-b09`
- **堆**：当前最大 46,832 KB、最大堆大小 59,392 KB（配置 60MB，扣除一个 Survivor）
- **垃圾收集器**：`PS MarkSweep` 收集 1 次 0.025 秒；`PS Scavenge` 收集 3 次 0.014 秒
- **操作系统 / 体系结构 / 处理程序数**：Windows 10、amd64、8
- **VM 参数**：`-Xms60m -Xmx60m -XX:SurvivorRatio=8`，后面还挂着 IDEA 的 `-javaagent`
- **类路径 / 库路径 / 引导类路径**

它等价于把 `jps -v`、`jinfo -flags`、`jcmd VM.info` 合成一屏。排查"这个进程到底用了什么参数"时，比敲三个命令快。

## VisualVM

### 基本情况

- VisualVM 是一个功能强大的**多合一故障诊断和性能监控**的可视化工具
- 它集成了多个 JDK 命令行工具：显示虚拟机进程及配置环境信息（`jps`、`jinfo`），监视 CPU、GC、堆、方法区及线程的信息（`jstat`、`jstack`），**可以取代 jConsole**

"集成命令行工具"是它的定位：**VisualVM 本身不做采样，它把命令行工具的输出画成了图**。所以它同样受制于"JMX + perf data 能看到什么"，只是把数字变成了曲线。

### 插件的安装

VisualVM 的一大特点是支持插件扩展，安装很方便：既可以通过离线下载 `.nbm` 文件，在 Plugin 对话框的"已下载"页面添加，也可以在"可用插件"页面在线安装。

**建议安装：VisualGC。** 它把 G1/Parallel/Serial 的分区、Region 占用、GC 次数与耗时画成动态图，是理解"GC 到底在干什么"最直观的工具。

### 连接方式

![VisualVM 的连接入口：本地、远程、VM 核心 dump、快照](/imgs/jvm/gui-tools/2798609a18b4d58573fd286b4400af7c.png)

左侧树里的四类节点值得记住：

- **本地**：同一台机器上的 Java 进程，走 attach
- **远程**：`host:port` + JMX，需要目标进程开放 JMX 端口
- **VM 核心 dump**：分析 core 文件（进程崩溃后由操作系统产生）
- **快照**：保存下来的 profiling 结果，可离线打开

### 主要功能

1. 生成/读取堆内存快照
2. 查看 JVM 参数和系统属性
3. 查看运行中的虚拟机进程
4. 生成/读取线程快照
5. 程序资源的实时监控
6. 其他：JMX 代理连接、远程环境监控、CPU 分析和内存分析

### 概览

![VisualVM 概览页：PID、主类、JVM 版本、JVM 参数、系统属性，以及「出现 OOME 时生成堆 dump」开关](/imgs/jvm/gui-tools/65916724a988572cb55baaa87cd5ff21.png)

这张图里最有价值的是右下角那个 **「出现 OOME 时生成堆 dump：禁用」**。它对应 `-XX:+HeapDumpOnOutOfMemoryError`——**VisualVM 可以在运行时打开这个开关**，不需要重启进程。

这是少数几个真正能"线上开"的调优动作之一。它背后是 `HotSpotDiagnosticMXBean.setVMOption("HeapDumpOnOutOfMemoryError", "true")`，属于可管理的诊断选项。

![概览的另一部分：JVM 参数与系统属性](/imgs/jvm/gui-tools/30903ccf7552554eb592eb58dc36deb8.png)

![概览的实时曲线部分](/imgs/jvm/gui-tools/05634d7a68bfb4686107589cb601b86e.png)

![概览中的进程与环境信息](/imgs/jvm/gui-tools/2a28c50a73f8c09013ce153d4556b279.png)

### 生成和查看堆 dump

![在 VisualVM 中生成 heap dump：右键进程选 Dump，或点工具栏的 Dump 按钮](/imgs/jvm/gui-tools/159345d698a2a43d0df97998207eb142.png)

![生成的快照节点出现在左侧树中，右键即可另存为 .hprof 文件](/imgs/jvm/gui-tools/e532d12998d0a4138c3f97c455cda655.png)

![文件 → 装入，可以导入之前保存的 .hprof 文件](/imgs/jvm/gui-tools/662ceba5ce35dc208485dceb943e4402.png)

三步就是一个完整的取证闭环：**生成 → 另存 → 换台机器打开**。第二篇讲过 `jmap -dump`，VisualVM 的 Dump 按钮底层做的是一样的事，区别是它默认会先做一次 GC，所以你看到的是"存活对象"。

### 生成和查看线程 dump

类似于堆 dump，VisualVM 也能抓线程快照。原稿给了一个死锁测试程序：

![用于制造死锁的测试程序，以及 VisualVM 的线程页](/imgs/jvm/gui-tools/dde62a3e02d9e55ed05a6dbf9d7bca2e.png)

VisualVM 的线程页会直接用颜色标出**死锁**，并且可以和前一节气篇里 `jstack` 的输出对照着看——图形界面帮你算好了环，`jstack` 给你完整的栈和监视器地址。**两者不冲突：先看界面定位，再抓 `jstack` 存档**。

### CPU 抽样和内存抽样

![抽样器：CPU 抽样结果，按方法聚合的自用时间与调用次数](/imgs/jvm/gui-tools/c4500f769b65cdb8fa359d3e4b815dd2.png)

![内存抽样：按类聚合的实例数与字节数，以及分配时的调用栈](/imgs/jvm/gui-tools/7fe594abfe7dc20bc2409a9b05469fdc.png)

抽样器补上了命令行第一个短板：**方法级数据**。

它的原理是**周期性采样**（默认间隔很短），统计每个线程栈顶的方法，按方法聚合成"自用时间"。所以：

- 优点：开销小（不修改字节码），可以在测试环境长时间开着
- 缺点：**样本统计有误差**，短方法容易采不到；看不到精确调用次数

这一点和下一篇 JProfiler 的两种模式正好对应：VisualVM 的抽样器是 Sampling 思路，Arthas/JProfiler 的 Instrumentation 是改字节码思路。**前者看"哪里慢"，后者看"调了多少次"。**

## VisualVM 上的五种线程状态

这一节单独拎出来，因为它是课程里最少见、最容易搞混的一段：**VisualVM 的线程页用五种颜色区分线程，而这五种颜色不是 Java 的六种线程状态。**

![VisualVM 线程页的五种状态：运行、休眠、等待、驻留、监视](/imgs/jvm/jvisualvm-threads/image-20240115103145331.png)

先说结论（原稿的整理）：

- **运行（runnable）**：正在运行中的线程
- **休眠（timed_waiting）**：休眠线程，例如调用 `Thread.sleep`
- **等待（waiting）**：等待唤醒的线程，可通过调用 `Object.wait` 获得这种状态，**底层实现基于对象头中的 monitor 对象**
- **驻留（parked/waiting）**：等待唤醒的线程，和等待状态类似，只不过底层实现方式不同。处于这种状态的例子有线程池中的空闲线程、等待获取 `ReentrantLock` 锁的线程、调用了 `ReentrantLock` 的 `Condition.await` 的线程，**底层实现基于 `Unsafe` 类的 `park` 方法，在 AQS 中有大量应用**
- **监视（blocked）**：等待获取 monitor 锁的线程，例如等待进入 `synchronized` 代码块的线程

五种颜色，两种阻塞机制，一个关键区别：

| 显示 | Java 状态 | 底层机制 | 典型场景 |
| --- | --- | --- | --- |
| 运行 | `RUNNABLE` | — | 正在跑，或在等 I/O（Java 里 I/O 也算 RUNNABLE） |
| 休眠 | `TIMED_WAITING` | `Thread.sleep` / `parkNanos` | 定时任务、退避重试 |
| 等待 | `WAITING` | `Object.wait`（monitor） | `wait/notify` 协作 |
| 驻留 | `WAITING` / `TIMED_WAITING` | `Unsafe.park`（AQS） | 线程池空闲、`ReentrantLock` 等锁、`Condition.await` |
| 监视 | `BLOCKED` | monitor 竞争 | 抢 `synchronized` 锁失败 |

**"等待"和"驻留"在 Java 状态上可能都是 `WAITING`，VisualVM 却分成两种颜色**——因为它看的是底层是 `wait` 还是 `park`。这就是为什么必须先理解 monitor 和 AQS 两套机制，否则看着两个线程状态一样、行为不一样，只能归为"玄学"。

### 一段能复现五种状态的代码

原稿给了一个测试类，把五种线程一次造出来：

```java
private static final ExecutorService singleThreadExecutor = Executors.newSingleThreadExecutor();
private static final ReentrantLock reentrantLockTest = new ReentrantLock();

public static void main(String[] args) {
    // 基于 println 方法中的 synchronized 代码块测试运行/监视线程
    Thread thread1 = new Thread(() -> {
        while (true) {
            System.out.println("运行或者监视线程1");
        }
    }, "运行或者监视线程1");
    thread1.start();

    Thread thread2 = new Thread(() -> {
        while (true) {
            System.out.println("运行或者监视线程2");
        }
    }, "运行或者监视线程2");
    thread2.start();

    // monitor 对象等待线程
    Object lock = new Object();
    Thread thread3 = new Thread(() -> {
        synchronized (lock) {
            try {
                lock.wait();
            } catch (InterruptedException e) {
                e.printStackTrace();
            }
        }
    }, "等待线程synchronized");
    thread3.start();

    // Condition.await 的线程为驻留线程
    ReentrantLock reentrantLock = new ReentrantLock();
    Condition condition = reentrantLock.newCondition();
    Thread thread4 = new Thread(() -> {
        reentrantLock.lock();
        try {
            condition.await();
        } catch (InterruptedException e) {
            e.printStackTrace();
        } finally {
            reentrantLock.unlock();
        }
    }, "等待线程reentrantLock");
    thread4.start();

    // 休眠线程
    Thread thread5 = new Thread(() -> {
        try {
            Thread.sleep(1000000);
        } catch (InterruptedException e) {
            e.printStackTrace();
        }
    }, "休眠线程");
    thread5.start();

    Thread thread6 = new Thread(ThreadTest::lockMethod, "reentrantLock运行线程");
    thread6.start();

    // 等待获取 reentrantLock 的线程为驻留线程
    Thread thread7 = new Thread(() -> {
        try {
            TimeUnit.MICROSECONDS.sleep(10);
        } catch (InterruptedException e) {
            e.printStackTrace();
        }
        lockMethod();
    }, "reentrantLock监视线程");
    thread7.start();

    // 线程池中的空闲线程为驻留线程
    singleThreadExecutor.execute(() -> {
        // 线程池中的线程是懒加载，需要运行任务之后才会产生线程
        System.out.println("驻留线程运行");
    });
}

private static void lockMethod() {
    reentrantLockTest.lock();
    try {
        while (true) {
        }
    } finally {
        reentrantLockTest.unlock();
    }
}
```

这里借用的锁是 `System.out.println` 内部的 `synchronized`：

```java
// java.io.PrintStream#println(java.lang.String)
public void println(String x) {
    // this 表示 System.out 这个 PrintStream 对象
    synchronized (this) {
        print(x);
        newLine();
    }
}
```

两个死循环线程同时抢 `System.out` 的监视器，于是状态在**运行**和**监视**之间来回跳——这就是"运行/监视"的活教材。

![运行后打开 VisualVM 的线程页：两个 println 线程交替、synchronized 等待线程、reentrantLock 相关线程、线程池空闲线程](/imgs/jvm/jvisualvm-threads/image-20240115103923438.png)

按代码顺序读这张图：

- 两个**运行/监视线程**因为抢同一个 `synchronized` 锁，可以明显看出在交替运行，状态分别处于**运行**和**监视**
- **等待线程 synchronized** 调用了 `Object.wait`，一直处于**等待**
- 休眠线程省去
- 重点是和 reentrantLock 相关的三个线程。原稿在这里主动纠错：图上标注的"等待线程 reentrantLock"**实际应该是"驻留线程 reentrantLock"**——无论是通过 `Condition.await`，还是在阻塞等待锁的过程中，都处于**驻留**而不是**等待**。查源码后发现它们最终都调用了 `Unsafe.park`
- **pool-1-thread-1** 是线程池里的空闲线程，也属于**驻留**

这个纠错本身就是最好的教学：**看状态名会看错，看源码里的 `park` 不会。**

![线程 dump：栈顶的 park 调用印证了「驻留」的判定](/imgs/jvm/jvisualvm-threads/image-20240115104500370.png)

![线程 dump 中的状态与监视器信息](/imgs/jvm/jvisualvm-threads/image-20240115105146774.png)

线程 dump 是最终的证据。判断一个"卡住"的线程到底卡在哪，只看颜色不够，要看栈顶：

<div class="run-result">
<p>运行结果</p>
<pre><code>"pool-1-thread-1" #13 waiting on condition
   java.lang.Thread.State: WAITING (parking)
        at jdk.internal.misc.Unsafe.park(Native Method)
        - parking to wait for  &lt;0x00000007...&gt; (a java.util.concurrent.locks.AbstractQueuedSynchronizer$ConditionObject)
        at java.util.concurrent.LinkedBlockingQueue.take(LinkedBlockingQueue.java:435)
        at java.util.concurrent.ThreadPoolExecutor.getTask(ThreadPoolExecutor.java:1092)</code></pre>
</div>

`WAITING (parking)` 加上 `parking to wait for ... AbstractQueuedSynchronizer` —— 这一行就把"驻留"钉死了。

## 远程监控的代价

VisualVM 连远程，需要在**目标进程启动时**加上 JMX 参数。原稿给的例子：

```bash
-Djava.rmi.server.hostname=192.168.10.100 \
-Dcom.sun.management.jmxremote=true \
-Dcom.sun.management.jmxremote.port=8889 \
-Dcom.sun.management.jmxremote.ssl=false \
-Dcom.sun.management.jmxremote.authenticate=false
```

逐个说：

- `-Djava.rmi.server.hostname`：**远程服务器对外可达的主机名/IP**。这一项写错，客户端连上端口却拿不到数据——因为 RMI 在握手后会让客户端去连"另一个地址"
- `-Dcom.sun.management.jmxremote`：是否支持远程 JMX 访问，默认 true
- `-Dcom.sun.management.jmxremote.port`：JMX 远程端口
- `-Dcom.sun.management.jmxremote.ssl`：是否对连接开启 SSL，**默认开启**
- `-Dcom.sun.management.jmxremote.authenticate=false`：是否开启用户认证，**默认开启**

后两项都设成 `false`，等于**把完整的 JMX 管理能力开放给任何能访问 8889 端口的人**：可以 dump 堆、可以执行 `System.gc()`、可以改可管理参数、可以通过 MBean 调用业务方法。

这是这一节唯一需要记住的安全结论：**开了 JMX 端口就等于开了后门**。生产上要么上 SSL + 密码文件，要么只绑定 127.0.0.1 走 SSH 隧道：

```bash
ssh -L 8889:127.0.0.1:8889 user@server
```

然后本地 VisualVM 连 `localhost:8889`。

顺带一个现实判断：**VisualVM 从 JDK 9 起就不再随 JDK 发布了**，需要单独从 visualvm.github.io 下载。所以"用 jdk/bin 里的 jvisualvm"这条经验，在 JDK 17 上找不到那个文件——不是被删了，是搬家了。

## 结论

- 图形工具补的是三件事：方法级数据、远程接入、可视化。jConsole 只做到第三件，VisualVM 三件都有。
- jConsole 是 JMX 客户端，Local 连接靠同用户可读的 perf 文件，所以换用户或关 `UsePerfData` 都连不上。
- 内存页的「执行 GC」按钮、VisualVM 的「出现 OOME 时生成堆 dump」开关，是少数能运行时操作的动作；前者别在生产点。
- **五种颜色对应两种阻塞机制**：`wait`（monitor）显示"等待"，`park`（AQS）显示"驻留"，抢 `synchronized` 失败显示"监视"。状态名一样不代表行为一样。
- 远程 JMX 的 `authenticate=false` + `ssl=false` 是裸奔，用 SSH 隧道。

下一篇进 MAT：怎么从一份 `.hprof` 里找出"到底是谁在占内存"，以及浅堆、深堆、支配树这几个概念的准确含义。
