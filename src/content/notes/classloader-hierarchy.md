---
title: 类加载器与三层结构
section: 类加载机制
order: 9
description: Bootstrap、Platform、App 三层各管哪些类，以及"两个类是不是同一个类"怎么判断。
published: false
---

本文基于 **JDK 25 LTS** 的 HotSpot。文中输出是本机 `java 17.0.17` 的运行结果，JDK 25 的类加载器名称与层次不变（`jdk.internal.loader.ClassLoaders$AppClassLoader`、`$PlatformClassLoader`），只有模块列表会随版本增删。

## 内存结构概述

类加载子系统在 JVM 里的位置，看这张完整的架构图：

![JVM 架构（英文版）](/imgs/jvm/classloader-subsystem/ch02-arch-en-1676176439544-3.jpg)

对应的中文版：

![JVM 架构（中文版）](/imgs/jvm/classloader-subsystem/ch02-arch-cn.jpg)

简化成三层关系：

![JVM 架构简图](/imgs/jvm/classloader-subsystem/ch02-arch-simple.jpg)

如果把类加载子系统单独拿出来看，它的输入是 Class 文件，输出是方法区里的类结构和堆里的 `Class` 对象：

![类加载子系统的位置](/imgs/jvm/classloader-subsystem/image-20250601201316171.png)

还有一张更细的 JVM 结构图，把类加载器、运行时数据区、执行引擎三块的关系画全了：

![JVM 详细结构](/imgs/jvm/classloader-subsystem/ch01-jvm-structure.jpg)

## 类加载器

类加载器（ClassLoader）是 JVM 的一部分，负责把 Class 文件加载到内存中。

![类加载器的职责](/imgs/jvm/classloader-subsystem/image-20250601202544802.png)

它只有一个职责：把字节流变成虚拟机里的一个类。具体是三件事——找到字节流、把它解析成方法区里的运行时结构、在堆里生成一个 `java.lang.Class` 对象作为访问入口。

![类加载器与类的关系](/imgs/jvm/classloader-subsystem/image-20230715160549099.png)

它不负责验证是否通过（那是链接阶段的事），也不负责类能不能跑（那是执行引擎的事）。这个边界要记住，否则后面看"加载成功但初始化失败"会想不通。

## 类的加载过程

类加载分三个阶段：**加载（Loading）、链接（Linking）、初始化（Initialization）**。

![类的加载过程](/imgs/jvm/classloader-subsystem/image-20230715160902440.png)

链接又分三步：验证、准备、解析。

![链接的三个环节](/imgs/jvm/classloader-subsystem/image-20230715160041801.png)

验证阶段要确认字节码合法、符合规范，比如检查魔数、版本号、元数据、字节码指令：

![验证阶段](/imgs/jvm/classloader-subsystem/image-20221012155242958-1676176439545-9.png)

![字节码验证](/imgs/jvm/classloader-subsystem/image-20221012155632719-1676176439545-10.png)

![符号引用验证](/imgs/jvm/classloader-subsystem/image-20221012155607821-1676176439545-11.png)

这三步的细节在第 10 篇逐条展开。

## 类加载器分类

JVM 支持两种类型的类加载器：**引导类加载器（Bootstrap ClassLoader）** 和 **自定义类加载器（User-Defined ClassLoader）**。

从概念上讲，自定义类加载器一般指程序中由开发人员自定义的一类类加载器。但 Java 虚拟机规范中把所有派生于抽象类 `ClassLoader` 的类加载器都划分为自定义类加载器，无论实现类叫什么名字。

按这个定义，日常说的四层其实只有两类：

![类加载器分类](/imgs/jvm/classloader-subsystem/image-20230715161227349.png)

四个加载器的层次关系：

![四层加载器](/imgs/jvm/classloader-subsystem/image-20221011173011832-1676176439545-13.png)

| 加载器 | 实现类 | 加载什么 |
| --- | --- | --- |
| 启动类加载器（Bootstrap） | 虚拟机内部实现（C++） | `java.base` 等核心模块 |
| 平台类加载器（Platform） | `ClassLoaders$PlatformClassLoader` | `java.sql`、`java.xml.crypto` 等平台模块 |
| 应用程序类加载器（App） | `ClassLoaders$AppClassLoader` | classpath 上的应用类与第三方 jar |
| 自定义加载器 | 继承 `ClassLoader` | 由你决定 |

三者之间是**组合**关系，不是继承。每个 `ClassLoader` 实例里有一个 `parent` 字段，所谓的"父加载器"就是这个字段，跟类继承体系没有关系。

跑一段代码就能看到实际对象：

```java
public class LoaderDemo {
    public static void main(String[] args) {
        ClassLoader app = ClassLoader.getSystemClassLoader();
        ClassLoader platform = app.getParent();
        ClassLoader boot = platform.getParent();

        System.out.println("app      = " + app + "  name=" + app.getName());
        System.out.println("platform = " + platform + "  name=" + platform.getName());
        System.out.println("boot     = " + boot);
    }
}
```

<div class="run-result">
<p>运行结果</p>
<pre><code>app      = jdk.internal.loader.ClassLoaders$AppClassLoader@70dea4e  name=app
platform = jdk.internal.loader.ClassLoaders$PlatformClassLoader@19469ea2  name=platform
boot     = null</code></pre>
</div>

三个细节值得注意：

- 类名是 `jdk.internal.loader.ClassLoaders$...`，不是老资料里的 `sun.misc.Launcher$AppClassLoader`。JDK 9 起实现类搬到了 `jdk.internal.loader` 包。
- `getName()` 返回小写的 `app`、`platform`。JDK 9 给加载器加了名字，就是为了让日志和 `jcmd VM.classloader_stats` 的输出可读。
- **启动类加载器拿到的是 `null`，不是某个对象。** 它由虚拟机内部实现（早期是纯 C++），规范约定 `getClassLoader()` 对由它加载的类返回 `null`，这个约定从 JDK 1.0 保留到现在。

![加载器层次与委派](/imgs/jvm/classloader-subsystem/image-20230715161558630.png)

### 引导类加载器

用 C/C++ 实现，嵌套在 JVM 内部，**并不继承 `ClassLoader`**，没有父加载器。

它用来加载 Java 的核心库，负责提供 JVM 自身需要的类。它只加载包名为 `java`、`javax`、`sun` 等开头的类（JDK 9 之后按模块划分）。出于安全考虑，**引导类加载器只加载有签名的 jar 包**。

它并不继承 `ClassLoader`，所以 `getClassLoader()` 返回 `null`。

### 扩展类加载器（JDK 9 起为平台类加载器）

原稿这一节讲的是 `sun.misc.Launcher$ExtClassLoader`，**这个类在 JDK 9 之后不存在了**。

JDK 8 及以前，扩展类加载器由 `sun.misc.Launcher$ExtClassLoader` 实现，父加载器是启动类加载器，从 `java.ext.dirs` 系统属性指定的目录加载，是一种 Java 系统类库的扩展机制。

JDK 9 引入模块系统后，这套机制被移除（JEP 220），替换为**平台类加载器** `jdk.internal.loader.ClassLoaders$PlatformClassLoader`。它加载的是 `java.sql`、`java.xml.crypto`、`java.compiler` 这类平台模块，不再是"从某个目录扫 jar"。

所以今天看到 `java.ext.dirs` 或者 `-Djava.ext.dirs=...` 的用法，可以直接判定为过期——JDK 9 之后这个参数会被忽略或报错。

### 系统类加载器

`jdk.internal.loader.ClassLoaders$AppClassLoader`，日常也叫应用类加载器。

它负责加载环境变量 `classpath` 或系统属性 `java.class.path` 指定路径下的类库，是程序中默认的类加载器。一般来说，Java 应用的类都是由它来完成加载的。

可以通过 `ClassLoader.getSystemClassLoader()` 获取到它。

### 用户自定义类加载器

开发人员可以通过继承抽象类 `ClassLoader` 的方式，实现自己的类加载器，以满足一些特殊需求。

第 12 篇会写一个完整的实现，并演示热替换与类卸载。

### 查看根加载器能加载的目录

JDK 8 时代可以用 `-Xbootclasspath` 系列参数打印或修改引导类加载器的加载路径：

```bash
java -Xbootclasspath/a:. -XX:+PrintBootstrapClassPath
```

JDK 9 之后不再有"引导类加载路径"这个概念，取而代之的是模块。想知道某个类由哪个加载器加载，最直接的方式是打印它的加载器：

```java
System.out.println(String.class.getClassLoader());          // null
System.out.println(java.sql.Driver.class.getClassLoader()); // platform
```

## 关于 ClassLoader

`ClassLoader` 是一个抽象类，除了引导类加载器，所有类加载器都继承它。

它有几个关键方法：

| 方法 | 作用 |
| --- | --- |
| `loadClass(String)` | 加载类，遵循双亲委派 |
| `findClass(String)` | 查找类，自定义加载器重写这个 |
| `defineClass(byte[], int, int)` | 把字节数组定义成 Class |
| `getParent()` | 返回父加载器 |
| `getSystemClassLoader()` | 返回系统类加载器 |

自定义加载器通常重写 `findClass`，而不是 `loadClass`——重写后者会破坏双亲委派。

## 双亲委派机制（简介）

类加载器收到加载请求时，不会自己先加载，而是委派给父加载器；父加载器再委派给它的父加载器，直到启动类加载器。只有父加载器无法完成时，子加载器才尝试自己加载。

![双亲委派](/imgs/jvm/classloader-subsystem/image-20230715163555904.png)

![委派的方向](/imgs/jvm/classloader-subsystem/image-20230715162959841.png)

它的作用是保证核心类库不被篡改：你自己写一个 `java.lang.String`，永远不会被加载，因为请求最终会到启动类加载器，它发现核心库里有这个类，直接返回，你的版本没有机会。

第 11 篇会把 `loadClass` 的源码和四次"破坏"讲清楚。

## 如何判断两个 class 对象是否相同

虚拟机判断两个 `Class` 对象是否相同，要求**全限定名相同**且**定义类加载器是同一个实例**。两者缺一不可。

实测：用两个独立的加载器实例加载同一份 `SameName.class`：

<div class="run-result">
<p>运行结果</p>
<pre><code>false
Test$MyLoader@5305068a
Test$MyLoader@1f32e575</code></pre>
</div>

`c1 == c2` 为 `false`，彼此的 `getClassLoader()` 也不同。后果很直接：`c1` 的实例不能赋给 `c2` 类型的变量，强转会抛 `ClassCastException`，提示信息往往是"cannot be cast to SameName"——两个名字明明一样。

所以线上看到"同一个类却 ClassCastException"，第一反应不该是代码写错，而是**有没有两个加载器都加载了这个类**。

## 数组类由虚拟机直接创建

数组的 `Class` 对象不是任何加载器"加载"出来的，虚拟机在需要时直接创建它。但**数组的元素类型仍需要类加载器去创建**：

1. 如果元素类型是引用类型，就遵循定义的加载过程递归加载和创建元素类型。
2. 虚拟机使用指定的元素类型和维度创建新的数组类。

所以：

<div class="run-result">
<p>运行结果</p>
<pre><code>Object.class  loader = null
int[].class   loader = null
String[].class loader = null
LoaderDemo    loader = jdk.internal.loader.ClassLoaders$AppClassLoader@70dea4e</code></pre>
</div>

`int[]` 的加载器是 `null`，因为基本类型没有加载器；`String[]` 也是 `null`，因为它与元素类型 `String` 的加载器保持一致。如果你写 `LoaderDemo[]`，它的加载器就会是 App——**数组类的加载器永远跟随元素类型**。

## `loadClass` 和 `forName` 差在哪

| 方式 | 是否初始化 |
| --- | --- |
| `ClassLoader.loadClass("X")` | 否，只加载与链接 |
| `Class.forName("X")` | 是，加载后立即初始化 |

`Class.forName` 最适合用来加载 JDBC 驱动这类"必须执行静态块才能注册自己"的类；如果只是想看看某个类存不存在、取它的字段和方法，用 `loadClass` 更轻。

## 这一篇的结论

- 类加载器只负责把字节流变成类，不负责验证通过与否，也不负责执行。
- 四层加载器里只有引导类加载器不是 `ClassLoader` 子类，其余三层都是"自定义类加载器"。
- 三层加载器之间是 `parent` 字段的委派关系，不是类继承关系。
- 启动类加载器在 Java 层表现为 `null`；平台加载器负责 `java.sql` 这类平台模块。
- 扩展类加载器在 JDK 9 已被平台类加载器取代，`java.ext.dirs` 机制移除。
- 数组类由虚拟机直接创建，加载器跟随元素类型。
- 两个类相同 = 全限定名相同 + 定义类加载器是同一个实例。
- `loadClass` 不初始化，`Class.forName` 初始化。
