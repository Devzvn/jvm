---
title: C1、C2、分层编译与 AOT
section: 执行引擎
order: 27
description: 两个编译器各自优化什么、五层编译怎么协作、去优化为什么是必要设计，以及 AOT 与 Graal 在 JDK 27 的结局。
published: false
---

HotSpot 里不只一个 JIT 编译器，而是两个：C1 编译快、优化浅；C2 编译慢、优化深。让它们协作的那套机制叫分层编译。这一篇讲清三件事：两个编译器各自做什么、编译结果为什么会被推翻、以及"提前编译"这条路在 JDK 25 到 JDK 28 之间变成了什么样。

本文基于 **JDK 25 LTS** 的 HotSpot，并标注 JDK 27、JDK 28 的差异。编译层级与参数实测取自本机 `java 17.0.17`（Windows x64，12 核）。

## 两个编译器

HotSpot 内嵌两个 JIT 编译器：

- **Client Compiler（C1）**：对字节码进行**简单和可靠的优化，耗时短**，以达到更快的编译速度。它关心的是"多快能编译完"。
- **Server Compiler（C2）**：进行**耗时较长的优化，以及激进优化**，优化的代码执行效率更高，用 C++ 实现。它关心的是"编译出来的代码能跑多快"。

原稿用 `-client` / `-server` 来指定用哪个：

| 参数 | 含义 | 今天的状况 |
| --- | --- | --- |
| `-client` | 运行在 Client 模式，使用 C1 | JDK 9 起被忽略，不再切换编译器 |
| `-server` | 运行在 Server 模式，使用 C2 | 服务端 VM 的默认形态，仍然有效 |

单独指定一个编译器的时代已经过去了。今天两个编译器是协作关系，不是二选一。

## 分层编译：五个层级

**分层编译（Tiered Compilation）** 的策略是：程序解释执行（不开启性能监控）可以触发 C1 编译，把字节码编译成机器码，进行简单优化，也可以加上性能监控；C2 编译会根据性能监控信息进行激进优化。

具体分成五层：

| 层级 | 执行方式 | 是否带 profile | 用途 |
| --- | --- | --- | --- |
| Tier 0 | 解释器 | — | 冷启动、兜底 |
| Tier 1 | C1 | 不带 | 简单方法，一次编到底就够 |
| Tier 2 | C1 | 带有限 profile | C2 队列排不上时的过渡 |
| Tier 3 | C1 | 带完整 profile | 收集类型、分支、调用次数，喂给 C2 |
| Tier 4 | C2 | 使用 Tier 3 的 profile | 峰值性能 |

Java 7 引入分层编译，Java 8 起在服务端模式下默认开启。一旦开启，C1 和 C2 相互协作共同完成编译任务：C1 先上，把代码跑起来并顺便采集 profile；C2 拿到 profile 后做激进优化，产出最终版本。

实测一个方法的升级路径，时间单位是虚拟机启动后的毫秒：

<div class="run-result">
<p>运行结果</p>
<pre><code>     34   71       3       PrimeTest::isPrime (36 bytes)
     34   72       4       PrimeTest::isPrime (36 bytes)
     34   73 %     4       PrimeTest::isPrime @ 9 (36 bytes)
     34   71       3       PrimeTest::isPrime (36 bytes)   made not entrant
     34   72       4       PrimeTest::isPrime (36 bytes)   made not entrant</code></pre>
</div>

34ms 之内，`isPrime` 先被 Tier 3 编译（C1 + 完整 profile），紧接着被 Tier 4 重编（C2），然后 C1 版本退役。对一个只有 36 字节、被调用两千万次的方法，C1 版本几乎没有存在感——profile 采集得太快，C2 立刻接手。

这也解释了一个常见现象：**小方法的 `made not entrant` 特别多**。不是编译器在反复折腾，是层级在快速爬升。

相关参数：

- `-XX:TieredStopAtLevel=1`：只到 Tier 1，等价于"只用 C1"。启动快、峰值低，适合短命进程和测试。
- `-XX:-TieredCompilation`：关闭分层，退回"只用 C2"的旧模式，编译阈值由 `-XX:CompileThreshold` 决定。
- `-XX:CICompilerCount`：编译线程数。本机默认 12（与核数相关），C1 和 C2 各占一部分。

## C1 与 C2 各自优化什么

C1 的优化集中在"编译快、收益稳"的三类：

- **方法内联**：把被调用方法的代码直接编译到调用点，减少栈帧生成、参数传递和跳转。
- **去虚拟化**：如果运行时观测到某个虚调用只有一个实现类，就把它当成直接调用，进而内联。
- **冗余消除**：把运行期不会执行的代码折叠掉，例如条件恒为真的分支。

C2 的优化建立在**逃逸分析**之上。逃逸分析判断一个对象会不会逃出方法或线程，据此做三件事：

- **标量替换**：用标量值代替聚合对象的属性值，对象根本不必创建。
- **栈上分配**：未逃逸的对象分配在栈上而不是堆上，随方法结束自动回收。
- **同步消除**：如果锁对象不可能被其他线程访问，`synchronized` 直接消掉。

这三件事在第 18 篇讲堆的时候展开过，`-XX:+EliminateAllocations` 就对应标量替换。放在这里看的重点是：**C2 的激进优化全都依赖"运行时观测到的假设"**。假设成立时收益巨大，假设失效时必须能退回去——这就引出了去优化。

## 去优化：编译器的结论可以被推翻

![解释器与编译器之间的双向通道：即时编译往下，逆优化往上](/imgs/jvm/execution-engine/image-20240106200501207.png)

这张图画的是两个方向：解释器到编译器是**即时编译**，编译器回解释器是**逆优化**（deoptimization）。

去优化的触发点叫 **uncommon trap**。举个具体的例子：

```java
static int pick(boolean flag) {
    return flag ? 1 : 2;
}
```

如果一百万次调用里 `flag` 全是 `true`，C2 会把这个分支优化成"直接返回 1"，甚至把调用点的 `pick` 内联掉。第一百万零一次传 `false` 时，编译代码里的假设不成立，CPU 在检查点陷入 uncommon trap：**当前栈帧被重建、执行回到解释器、这个方法标记为 `made not entrant`、重新收集 profile**。之后可能再编译一次，这次带上了两个分支的信息。

这套机制的意义在于：**JIT 可以大胆假设，因为错了能退**。如果没有去优化，编译器只能做"绝对安全"的优化，激进优化一个都不敢做。这也是第 25 篇说解释器是"逃生门"的具体含义——它不是给编译失败兜底的，是给编译**成功但假设失效**兜底的。

代价是性能曲线不平滑：去优化发生时，正在跑的代码突然变慢，重新编译又要时间。线上表现是偶发的延迟尖刺，日志里能看到 `made not entrant` 密集出现。

## AOT：三次不同的尝试

"提前编译"（Ahead of Time）和"即时编译"相对：即时编译发生在**程序运行过程中**，AOT 发生在**程序运行之前**。

### 第一次：jaotc

JDK 9 引入了实验性 AOT 编译工具 `jaotc`。它借助 Graal 编译器，把输入的 Java 类文件转换为机器码，存放进生成的动态共享库：

```text
.java -> .class -> (使用 jaotc) -> .so
```

好处是虚拟机加载已经预编译成二进制库的代码，可以直接执行，不必等待 JIT 预热，减少"第一次运行慢"的体验。

原稿列了三条缺点，今天看仍然成立：

- **破坏了"一次编译，到处运行"**：必须为每个硬件和操作系统编译对应的发行包。
- **降低了 Java 链接过程的动态性**：加载的代码在编译期就必须全部已知。
- **支持范围有限**：最初只支持 Linux x64 上的 java.base。

这套方案在 JDK 17 被移除（JEP 410，Remove the Experimental AOT and JIT Compiler）。原因不复杂：它把 Java 变成"半静态"的语言，收益却只在启动阶段，维护成本远大于收益。

### 第二次：Leyden 的 AOT Cache

JDK 24 起，Project Leyden 换了一条路：不再提前编译成 `.so`，而是**把一次训练运行的结果缓存起来**，生产运行时直接加载。

- **JDK 24（JEP 483）**：AOT cache 保存类的加载与链接结果，启动时不必重新加载和链接。
- **JDK 25（JEP 514）**：把"训练 + 生成缓存"合成一条命令。
- **JDK 25（JEP 515）**：AOT cache 里再存方法执行 profile，让 C2 在生产运行一开始就能编译热点方法，不必等待 profile 采集。
- **JDK 28（JEP 544，目标版本）**：AOT cache 里再存**编译好的本地代码**，启动时直接加载。

命令形态（JDK 25 起）：

```bash
# 训练运行，顺便产出缓存
java -XX:AOTCacheOutput=app.aot -cp app.jar com.example.App

# 生产运行，直接吃缓存
java -XX:AOTCache=app.aot -cp app.jar com.example.App
```

和 jaotc 的关键区别：**AOT cache 不取代 JIT**。缓存命中就用，不命中或已失效就回落到解释器和 JIT，动态性一点没丢。这也是它没有"破坏一次编译到处运行"这个缺点的原因——缓存是部署产物，不是语言语义的一部分。

### 第三次讨论：JIT 本身会被取代吗

原稿在结尾写"Graal 编译器未来可期"，理由是它在短短几年追平了 C2。

现实给出了相反的答案。JDK 10 通过 JVMCI（JVM Compiler Interface）把 Graal 作为实验性 JIT 引入，用 `-XX:+UnlockExperimentalVMOptions -XX:+UseJVMCICompiler` 激活。这套机制让 HotSpot 可以把 JIT 换成第三方实现。**JDK 27 移除了 JVMCI**（JDK-8382582）：

- 删除 HotSpot 中的 JVMCI 代码；
- 删除模块 `jdk.internal.vm.ci`、`jdk.graal.compiler`、`jdk.graal.compiler.management`；
- 删除所有名字含 `JVMCI` 的参数，以及 `-XX:+UseGraalJIT`。

需要注意移除的后果不是"警告后忽略"，而是**参数进了未识别列表，JVM 直接启动失败**：

<div class="run-result">
<p>运行结果</p>
<pre><code>$ java -XX:+UseJVMCICompiler -version
Unrecognized VM option 'UseJVMCICompiler'
Error: Could not create the Java Virtual Machine.</code></pre>
</div>

所以升级到 JDK 27 之前，要清掉启动脚本、容器环境变量、CI 矩阵里所有 JVMCI 相关的开关。GraalVM 本身没有被删除，它作为独立发行版继续存在（Native Image 是它今天最主要的价值），只是不再以"可插拔 JIT"的形式挂在 HotSpot 上。

## 结论

- C1 求编译快，做内联、去虚拟化、冗余消除；C2 求跑得快，以逃逸分析为基础做标量替换、栈上分配、同步消除。
- 一般来讲，JIT 编译出来的机器码性能比解释器高；C2 的启动时间比 C1 长，系统稳定执行以后，C2 的执行速度远快于 C1。这两句是整套机制的最终结论。
- 分层编译五层，Tier 3 采集 profile，Tier 4 用 profile 做激进优化，方法通常几十毫秒内就爬到 Tier 4。
- 去优化不是故障，是激进优化的配套机制；uncommon trap 让编译代码能安全退回解释器。
- jaotc 那条路（提前编译成 `.so`）在 JDK 17 终止；Leyden 的 AOT cache 是另一条路，缓存训练结果而不取代 JIT。
- Graal 作为 HotSpot 可插拔 JIT 的实验在 JDK 27 结束，JVMCI 整体移除，"未来可期"没有兑现。
- 升级到 JDK 27 时，第一件要检查的事是启动参数里有没有 JVMCI 相关选项。
