---
title: JProfiler、Arthas 与 JMC：三个替代品
section: 监控与调优
order: 43
description: 采样与字节码增强两条路的差别、Arthas 在线上不用改启动参数的原因，以及 JFR 为什么能把开销压到可以常开。
published: false
---

MAT 只能看 dump，VisualVM 的抽样器只能看"哪里慢"。剩下两个空白：**方法调用的精确次数与耗时**、**线上不能重启的进程**。这一篇的三个工具各补一块。

三个工具代表三种路线，先摆出来：

| 工具 | 路线 | 是否需要改启动参数 | 开销 | 成本 |
| --- | --- | --- | --- | --- |
| JProfiler | 采样或字节码增强，二选一 | 需要（agent 或 attach） | 增强模式较高 | 商业授权 |
| Arthas | 运行时字节码增强，按需 | **不需要** | 只在你观测的方法上 | 开源 |
| JMC + JFR | 虚拟机内置的事件采集 | 需要（开 JFR） | 极低，可常开 | 免费 |

## JProfiler

### 基本情况

JProfiler 由 ej-technologies 开发，是一款 Java 应用性能诊断工具，功能强大，但**收费**。

在 Eclipse 里有 MAT 插件可以测内存，IDEA 里对应的就是 JProfiler。

### 特点

- 使用方便、界面操作友好
- 对被分析的应用影响小（提供模板）
- CPU、Thread、Memory 分析功能尤其强大
- 支持对 JDBC、NoSQL、JSP、Servlet、Socket 等进行分析
- 支持多种模式（离线、在线）的分析
- 支持监控本地、远程的 JVM
- 跨平台

"提供模板"这条容易被忽略：它指的是 JProfiler 预置了几套采集配置（CPU 记录、内存记录、数据库调用等），**开箱就是一套合理的默认值**，不用自己摸参数。这是商业工具相对开源工具的主要优势——不是功能多，是默认值调得好。

### 数据采集方式

![JProfiler 启动时的四个选项：新建会话、附加到运行中的 JVM、打开快照、连接到远程](/imgs/jvm/gui-tools/1841770a1da5dc715dddbb120b133f40.png)

选择第二项（附加到正在运行的 Java 程序）后，会弹出采集方式窗口：

![采集方式选择：Sampling 或 Instrumentation](/imgs/jvm/gui-tools/8b868394690520228af2a8619941f1e5.png)

**两种方式，本质是两条技术路线：**

**Instrumentation（重构模式）**：JProfiler 的全功能模式。在 class 加载之前，把相关功能代码写进需要分析的 class 的字节码中，对正在运行的 JVM 有一定影响。

- 优点：功能强大，**调用堆栈信息是准确的**
- 缺点：要分析的 class 较多时性能影响比较大，CPU 开销可能很高（取决于 Filter 的控制）。因此一般配合 Filter 使用，只对特定类或包分析

**Sampling（样本采集）**：类似于样本统计，每隔一定时间（5ms）把每个线程栈中方法的信息统计出来。

- 优点：对 CPU 的开销非常低，对应用影响小（即使不配任何 Filter）
- 缺点：一些数据/特性不能提供（例如方法的调用次数、执行时间）

原稿有一句说明很重要：

> JProfiler 本身没有指出数据的采集类型，这里的采集类型是针对方法调用的采集类型。因为 JProfiler 的绝大多数核心功能都依赖方法调用采集的数据，所以可以直接认为是 JProfiler 的数据采集类型。

为什么 Sampling 拿不到"调用次数"？因为它只是在 5ms 的瞬间看一眼栈顶，**短于 5ms 的方法可能一次都没被采到**。这是抽样统计的固有偏差，不是实现缺陷。

**怎么选**：想定位"哪个方法慢"用 Sampling（开销小、能长时间开）；想统计"这个方法被调了多少次、每次多久"用 Instrumentation（准确但有代价）。这和第一组讲 JIT 计数器时的取舍是同一类问题——**精确计数要付出插桩成本**。

### 遥感检测 Telemetries

![Telemetries 视图：CPU、GC、堆、线程数的实时曲线](/imgs/jvm/gui-tools/8599cc48d5305efc3b1ee29c1c5420aa.png)

这是 JProfiler 的"总览页"，把 CPU、GC 活动、堆占用、线程数放在一条时间轴上。它的用处是**建立相关性**：GC 活动飙高的时刻，CPU 是不是也飙了？线程数是不是在涨？

单看任何一个曲线都得不出结论，四条叠在一起才能看出因果。

### 内存视图 Live Memory

![Live Memory：按类聚合的实例数与大小，以及对象创建的热点](/imgs/jvm/gui-tools/cc1f7b65d7aff17753d7399391cd1acf.png)

class / class instance 的相关信息，例如对象的个数、大小、对象创建的方法执行栈、对象创建的热点。

五个子视图：

- **All Objects**：显示所有已加载类的列表和在堆上分配的实例数。**只有 Java 1.5 及以上（JVMTI）才会显示此图**（更老的 JVMPI 时代没有）
- **Record Objects**：查看特定时间段对象的分配，并记录分配的调用堆栈
- **Allocation Call Tree**：显示一棵请求树，或方法、类、包、J2EE 组件的分配信息
- **Allocation Hot Spots**：显示方法、类、包或已选类的分配热点列表，可以标注当前值并显示差异值，每个热点都能展开它的跟踪记录树
- **Class Tracker**：类跟踪视图可以包含任意数量的图表，显示选定类和包的实例数与时间

**Allocation Hot Spots 是这四个里最实用的**：它直接回答"谁在疯狂分配"。注意是"分配"，不是"占用"——分配多不等于泄漏，年轻代里的短命对象分配多只是让 GC 更忙。**泄漏看 Live Memory 的实例数增长，GC 压力看 Hot Spots 的分配速率。** 这两个问题经常被混为一谈。

其余视图：

- **Heap Walker**：堆遍历，功能等价于 MAT 的 histogram + 支配树
- **CPU Views**：CPU 分析，等价于采样器
- **Threads**：线程视图，等价于 `jstack` + 时间轴
- **Monitors & Locks**：监视器与锁，看锁竞争和死锁

JProfiler 的强项是**这些视图能联动**：从 CPU 视图里一个慢方法点进去，可以直接看它分配了哪些对象、被哪些线程调用、持有了哪些锁。VisualVM 做不到这种跳转。

## Arthas

### 为什么还需要一个

原稿把动机说得很直接：

> 前面两款工具也有缺点，都必须在服务端项目进程中配置相关监控参数，然后工具通过远程连接到项目进程，获取相关数据。这样就带来一些不便，比如线上环境的网络是隔离的，本地的监控工具根本连不上线上环境。并且类似于 JProfiler 这样的商业工具，是需要付费的。
>
> 那么有没有一款工具不需要远程连接，也不需要配置监控参数，同时提供了丰富的性能监控数据呢？

这就是 Arthas（阿尔萨斯，阿里开源）。

**关键在于它怎么做到的**：Arthas 是一个 attach 到目标进程的 Java 程序，它用 **JVMTI + Instrumentation**，在运行时把观测逻辑织入指定的方法字节码。所以：

- **不需要改启动参数**——启动之后 attach 上去就行
- **不需要开放 JMX 端口**——只要能在同一台机器上执行命令
- **不改代码、不重启**

代价是它**改了正在跑的字节码**。这是这一节必须记住的风险：增强过的类，栈帧里多了一层，JIT 的优化假设变了，某些内联失效。所以：

> 这些命令都通过字节码增强技术实现，会在指定类的方法中插入一些切面来实现数据统计和观测，因此在线上、预发使用时，请尽量明确需要观测的类、方法以及条件，**诊断结束要执行 `stop` 或将增强过的类执行 `reset` 命令**。

"明确类、方法、条件"是三层收窄：

```bash
watch com.example.OrderService createOrder '{params, returnObj}' \
  -x 2 -n 5 '#cost > 100'
```

这里 `-n 5` 限制只观测 5 次，`'#cost > 100'` 只抓耗时超过 100ms 的调用，`-x 2` 限制展开深度。**不收窄的 `watch * *` 会让应用直接卡死**——每条方法调用都织入统计，等于给全站加了同步开销。

### 基础指令

```text
help      # 查看帮助命令信息
cat       # 打印文件内容，和 linux 的 cat 类似
echo      # 打印参数，和 linux 的 echo 类似
grep      # 匹配查找，和 linux 的 grep 类似
tee       # 复制标准输入到标准输出和指定文件
pwd       # 返回当前工作目录
cls       # 清空当前屏幕区域
session   # 查看当前会话的信息
reset     # 重置增强类，将被 Arthas 增强过的类全部还原；服务端关闭时会重置所有增强过的类
version   # 输出当前目标 Java 进程所加载的 Arthas 版本号
history   # 打印历史命令
quit      # 退出当前 Arthas 客户端，其他客户端不受影响
stop      # 关闭 Arthas 服务端，所有客户端不受影响
keymap    # 快捷键列表及自定义
```

`quit` 和 `stop` 的区别值得记：`quit` 只是关掉你这个客户端，**增强还在**；`stop` 才是关掉服务端并还原所有增强。

### JVM 相关

```text
dashboard     # 当前系统的实时数据面板
thread        # 查看当前 JVM 的线程堆栈信息
jvm           # 查看当前 JVM 的信息
sysprop       # 查看和修改 JVM 的系统属性
sysenv        # 查看 JVM 的环境变量
vmoption      # 查看和修改 JVM 里诊断相关的 option
perfcounter   # 查看当前 JVM 的 Perf Counter 信息
logger        # 查看和修改 logger
getstatic     # 查看类的静态属性
ognl          # 执行 ognl 表达式
mbean         # 查看 MBean 的信息
heapdump      # dump java heap，类似 jmap 的 heap dump 功能
```

`dashboard` 是登录后第一眼就该看的：它把线程列表、CPU、内存、GC 放在一屏，每几秒刷新一次——**命令行版的 VisualVM 概览页**。

`ognl` 和 `getstatic` 是 Arthas 独有的能力：**在不改代码、不加日志的情况下，读一个对象的字段值、调一个静态方法**。这直接回答了第一篇清单里那两个问题——"不加 log，如何确定请求执行了某一行代码"、"如何实时查看某个方法的入参与返回值"。

```bash
# 看某个静态配置对象当前的值
getstatic com.example.Config MAX_RETRY

# 执行表达式
ognl '@com.example.Config@MAX_RETRY'
```

### class / classloader 相关

```text
sc            # 查看 JVM 已加载的类信息
sm            # 查看已加载类的方法信息
jad           # 反编译指定已加载类的源码
mc            # 内存编译器，把 .java 编译成 .class
retransform  # 加载外部的 .class 文件，retransform 到 JVM 里
redefine      # 加载外部的 .class 文件，redefine 到 JVM 里
dump          # dump 已加载类的 byte code 到特定目录
classloader   # 查看 classloader 的继承树、urls、类加载信息
```

`jad` 是排查"线上跑的到底是哪个版本的类"的利器——反编译出来的源码直接来自内存中的字节码，**不是**你仓库里的那份。第三组讲类加载时说过"同一个类名可能被两个 ClassLoader 加载"，`sc -d <class>` 会给出 ClassLoader 的 hash，`classloader -t` 给出继承树，两者配合能定位"类冲突"这类经典问题。

`redefine` 能热替换类，但限制很多：**不能改方法签名、不能增删字段、不能改继承关系**。它适合临时加一行日志，不适合发版。

### monitor / watch / trace 相关

```text
monitor   # 方法执行监控
watch     # 方法执行数据观测
trace     # 方法内部调用路径，并输出路径上每个节点的耗时
stack     # 输出当前方法被调用的调用路径
tt        # 方法执行数据的时空隧道，记录指定方法每次调用的入参和返回信息
```

`trace` 是排"这个方法为什么慢"的第一选择——它给出方法内部的调用树和每个节点的耗时，等价于一个不需要重启的 profiler：

```bash
trace com.example.OrderService createOrder '#cost > 50'
```

`tt`（Time Tunnel）更特别：它把每次调用的入参、返回值、耗时都存下来，之后可以**回放**任意一次调用（`tt -i 1003 -p`）。这解决了一个长期痛点——线上偶发问题，日志没打全，现场已经过去了。

### 一个现实提醒

Arthas 的能力边界就是 JVMTI 的能力边界。它看不到**已经在 JIT 编译后的机器码里的局部变量**（那些被优化掉或者放进寄存器的），也改不了 `final` 类的结构。而且它是**交互式**的，做自动化要靠 `--batch-mode` 或 HTTP API。

## JMC：官方的低开销方案

### 基本情况

- Java Mission Control（JMC）是 Java 官方提供的性能工具，一个用于对 Java 应用程序进行管理、监视、概要分析和故障排除的套件
- 包含一个 GUI 客户端，以及众多用来收集 JVM 性能数据的插件，如 JMX Console（访问存放各子系统运行数据的 MXBeans），以及虚拟机内置的高效 profiling 工具 **Java Flight Recorder（JFR）**
- JMC 的另一个优点是：**采用取样，而不是传统的代码置入技术，对应用性能的影响非常非常小，完全可以开着 JMC 来做压测**（唯一影响可能是 Full GC 多了）

![JMC 的实时监控：CPU、堆、GC、线程等指标随时间变化](/imgs/jvm/gui-tools/87be2f08eadbf9328346539fa328cede.png)

### JFR 为什么开销低

JFR 不是通过字节码插桩，而是**在虚拟机内部预置了大量的埋点（event）**。这些事件默认关闭或低频，开启后由虚拟机在关键路径上写入线程本地缓冲区，再由后台线程汇总到磁盘。

三个直接后果：

1. **开销可预测**：官方给的量级是默认配置下低于 1%，所以可以常年开着（`-XX:StartFlightRecording`），出事时直接看历史。
2. **能看到虚拟机内部**：GC 各阶段耗时、 safepoint 的等待时间与原因、JIT 编译与去优化、对象分配采样、锁竞争、异常统计——这些 `jstack` 和 profiler 都看不到。
3. **可以事后分析**：记录文件（`.jfr`）可以拿回本地用 JMC 打开，不需要连生产。

一个典型的启动方式：

```bash
-XX:StartFlightRecording=filename=app.jfr,duration=5m,settings=profile
```

`settings=profile` 比默认的 `default` 采样更密，适合压测；线上常驻用 `default`。

### 版本提醒

- **JFR 从 JDK 11 起开源**（JEP 328），之前是商业特性，需要 `-XX:+UnlockCommercialFeatures`
- **JMC 从 JDK 11 起不再随 JDK 发布**，要单独下载
- JDK 14 起有了 JFR 事件流 API（JEP 349），可以把事件实时推给外部系统

所以"JDK 自带 JMC"这条老经验在 JDK 11 之后就不成立了——和 VisualVM 一样，它们都从 JDK 里搬出去了。

## 其他工具

![其他诊断工具的定位对比](/imgs/jvm/gui-tools/ace1c8d1d3c972ac35612da0b898385a.png)

这一类工具的共同点是**都在解决"线上不能重启"和"看不到方法级数据"这两个矛盾**，区别在侵入程度：

- **Btrace**（原稿清单里的最后一个）：运行时追踪工具，可以在不停机的情况下跟踪方法调用、构造函数和系统内存信息。它用字节码插桩，是 Arthas 的前辈。
- **async-profiler**：基于 `AsyncGetCallTrace` + `perf` 的采样器，能同时采 CPU 和内存分配火焰图，开销极低。今天做性能分析的默认选择之一。
- **async-profiler / JFR 的火焰图**：把采样结果按调用栈聚合成火焰图，**横向宽度是占比，纵向是调用深度**。看火焰图只要找"最宽的塔"——那就是耗时最多的路径。

## 三个工具怎么串起来

真实的一次线上排查，顺序通常是这样：

1. **现象**：接口 P99 从 80ms 涨到 800ms，GC 日志显示 Full GC 每 10 分钟一次。
2. **`jstat` 采样**：`OU` 阶梯上升，每次 Full GC 后回不到原点 → 判定有对象在累积。
3. **`jcmd GC.heap_info` + `jmap -histo`**：某个业务类实例数异常。
4. **MAT 看 dump**：支配树里这个类排第一，引用链指向一个静态 Map。
5. **Arthas `watch`**：确认这个 Map 的 put 没有 remove 分支（不改代码就能验证）。
6. **改代码 + 回归**：`jstat` 再看，`OU` 曲线平了。

这条链路里，**每一个工具只回答一个问题**。工具箱的价值不在于哪个最强，而在于你知道下一步该拿哪个。

## 结论

- Instrumentation 与 Sampling 是两条路：前者精确但有插桩成本，后者开销小但拿不到调用次数。
- JProfiler 的优势是视图联动和开箱默认值，代价是授权费。
- Arthas 的关键是运行时 attach + 字节码增强，**不用改启动参数**，因此能在连不上 JMX 的环境里用；代价是必须收窄范围，用完 `stop`/`reset`。
- JMC 的 JFR 是唯一能常开的生产级 profiler，因为它在虚拟机内部埋点而不是插桩。
- VisualVM、JMC 都已从 JDK 中搬出，"JDK 自带"这条经验在 JDK 11 之后要更新。
- 工具只是链路的一环，能不能收敛取决于你是否知道下一步问什么。

下一篇是这一组的最后一篇，也是最能"看见"的一篇：读懂 GC 日志。
