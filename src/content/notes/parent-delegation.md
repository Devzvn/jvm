---
title: 双亲委派与它的四种破坏
section: 类加载机制
order: 11
description: 委派在防什么，什么时候必须打破它，以及"沙箱"在今天还剩多少。
published: false
---

本文基于 **JDK 25 LTS** 的 HotSpot，`loadClass` 的结构从 JDK 7 到 27 没有变。实测输出来自本机 `java 17.0.17`。

## 类加载器的必要性

类加载器不只是一个"加载 class 文件"的工具。它是 JVM 里唯一能决定"这个类从哪来、归谁管"的组件，由此带来三件事：

- **命名空间**：每个加载器有自己的类命名空间。同一个全限定名，在不同加载器下是不同的类。
- **隔离**：两个加载器加载的类互相不可见，除非通过父加载器共享。
- **可控性**：加载来源、时机、字节码内容都可以由程序决定。

![类加载器的作用](/imgs/jvm/classloader-again/v2-337365a800b7f5872b79d06522306fe3_720w.jpg)

类加载机制的基本特征有两条：**可见性**（子加载器能看到父加载器加载的类，反过来不行）和**单一性**（同一个类在同一个加载器里只会被加载一次）。

## 复习：类加载器的分类

![类加载器分类](/imgs/jvm/classloader-again/v2-8301dc5125d0d5a53a91414a2962e373_720w.jpg)

### 引导类加载器

![引导类加载器](/imgs/jvm/classloader-again/v2-908ad2b692192b32a39764e64d1d3eb8_720w.jpg)

C/C++ 实现，嵌套在 JVM 内部，不继承 `ClassLoader`，没有父加载器。加载 `java.base` 等核心模块，只加载有签名的 jar 包。

### 扩展类加载器

![扩展类加载器](/imgs/jvm/classloader-again/v2-23b2ccd8b612063ed5d9743f7fb7655a_720w.jpg)

原稿这里讲的是 `sun.misc.Launcher$ExtClassLoader`，父加载器是启动类加载器，从 `java.ext.dirs` 指定的目录加载。**JDK 9 之后这个类和这套机制都已移除**，替换为平台类加载器 `ClassLoaders$PlatformClassLoader`，按模块加载 `java.sql`、`java.xml.crypto` 等。

### 系统类加载器

`ClassLoaders$AppClassLoader`，加载 classpath 上的应用类和第三方 jar，是程序默认的加载器。

### 用户自定义类加载器

继承 `ClassLoader`，重写 `findClass`，用来做加密类加载、热部署、插件隔离。

## ClassLoader 源码解析

### 主要方法

![ClassLoader 类结构](/imgs/jvm/classloader-again/v2-d1e1f2e1cdcca89852705d7205428070_720w.jpg)

| 方法 | 作用 |
| --- | --- |
| `loadClass(String)` | 加载类，遵循双亲委派 |
| `findClass(String)` | 查找类，自定义加载器重写这个 |
| `defineClass(byte[], int, int)` | 把字节数组定义成 Class |
| `findLoadedClass(String)` | 查自己的缓存，已加载就返回 |
| `getParent()` | 返回父加载器 |
| `getSystemClassLoader()` | 返回系统类加载器 |
| `resolveClass(Class)` | 链接指定的类 |

### 继承体系

- `SecureClassLoader` 继承 `ClassLoader`，增加了权限相关的保护域（`ProtectionDomain`）支持。
- `URLClassLoader` 继承 `SecureClassLoader`，支持从 URL（文件、jar、网络）加载类。JDK 8 的 App/Ext 加载器都继承它。
- JDK 9 之后，`AppClassLoader` 和 `PlatformClassLoader` 改为继承 `BuiltinClassLoader`，不再用 `URLClassLoader`。

所以看老资料里的类继承图（`AppClassLoader extends URLClassLoader extends SecureClassLoader`），在 JDK 9+ 上已经不成立。

### `Class.forName` 与 `ClassLoader.loadClass`

| 方式 | 是否初始化 |
| --- | --- |
| `ClassLoader.loadClass("X")` | 否，只加载与链接 |
| `Class.forName("X")` | 是，加载后立即初始化 |
| `Class.forName("X", false, loader)` | 否，可指定加载器 |

`Class.forName` 最适合加载"必须执行静态块才能注册自己"的类，比如 JDBC 驱动。

## `loadClass` 的三段式

双亲委派不是抽象概念，它就是 `ClassLoader.loadClass` 里的一段逻辑，顺序固定：

```java
protected Class<?> loadClass(String name, boolean resolve) throws ClassNotFoundException {
    synchronized (getClassLoadingLock(name)) {
        Class<?> c = findLoadedClass(name);        // 1. 自己加载过就返回
        if (c == null) {
            try {
                if (parent != null) {
                    c = parent.loadClass(name, false);  // 2. 先问父加载器
                } else {
                    c = findBootstrapClassOrNull(name); // 父为 null 就问启动类加载器
                }
            } catch (ClassNotFoundException ignored) {
            }
            if (c == null) {
                c = findClass(name);               // 3. 父加载器都没有，自己找
            }
        }
        if (resolve) {
            resolveClass(c);
        }
        return c;
    }
}
```

这三步决定了行为：**先查缓存，再向上委派，实在找不到才自己加载**。所以"委派"的方向是向上的，加载的动作是向下落地的。

两个细节值得注意：

- `findLoadedClass` 保证一个加载器对同一个类名只加载一次，但只在**自己的**命名空间里有效。
- `synchronized (getClassLoadingLock(name))` 在 JDK 7 之后支持按类名分段加锁，注册了 `registerAsParallelCapable` 的加载器可以并行加载不同的类。

## 双亲委派的定义与本质

![双亲委派](/imgs/jvm/classloader-again/v2-2c0759689f3f11666b77d28e3abe0ca1_720w.jpg)

![委派流程](/imgs/jvm/classloader-again/1606312647105.png)

**定义**：类加载器收到加载请求时，不会自己先加载，而是委派给父加载器，父加载器再委派给它的父加载器，直到启动类加载器。只有父加载器无法完成时，子加载器才尝试自己加载。

**本质**：把"谁能加载这个类"的判定顺序固定下来，保证核心类的唯一性和不可替代性。

### 优势

- **避免类重复加载**：父加载器加载过的类，子加载器不会重复加载。
- **保护核心 API**：防止自定义的 `java.lang.String` 顶替 JDK 的 `String`。

### 劣势

- **父加载器无法访问子加载器的类**：SPI 场景下，`java.sql.Driver` 由启动加载器加载，而实现类在 classpath 上，父看不到子，只能靠 TCCL 打破。
- **隔离与共享的矛盾**：需要多版本共存时（Tomcat、OSGi），必须打破委派。

## 它在防两件事

**第一件：类的唯一性。**

第 9 篇测过：两个加载器加载同一份 `SameName.class`，得到两个不同的 `Class` 对象。如果放任每个加载器自己先找，`java.lang.Object` 可能被加载出好几份，`instanceof`、强制转换、锁的语义全部失效。委派保证"越核心的类越早被加载、且只加载一次"。

**第二件：核心 API 不被顶替。**

假设有人把一份自定义的 `java.lang.String` 放进 classpath。委派会让 App 加载器先问启动加载器，启动加载器在自己的模块里找到了 JDK 的 `String`，直接返回，自定义的那份永远不会被加载。

但这条防线其实还有更底层的一层。绕过委派、直接调用 `defineClass` 硬造一个 `java.lang.*` 的类，会在这里被拦下：

```java
static class D extends ClassLoader {
    Class<?> define(String n, byte[] b) { return defineClass(n, b, 0, b.length); }
}
```

<div class="run-result">
<p>运行结果</p>
<pre><code>java.lang.SecurityException: Prohibited package name: java.lang</code></pre>
</div>

`ClassLoader.preDefineClass` 在解析字节流之前就检查包名，`java.` 开头的包一律拒绝。所以"自定义 `java.lang.String`"这件事，在今天的 JDK 上有两道锁：委派顺序、包名检查。

## 破坏一：线程上下文类加载器

SPI 是第一个必须破坏委派的场景。

以 JDBC 为例：`java.sql.Driver` 接口由**启动类加载器**加载（它在 `java.sql` 模块里），而 MySQL 的驱动实现在应用的 classpath 上，由 App 加载器加载。启动加载器看不见 classpath，按委派顺序它永远找不到实现类。

解决办法是把"用哪个加载器找"从调用栈里拿出来，挂在线程上：

```java
Thread.currentThread().setContextClassLoader(myLoader);
```

`DriverManager` 和 `ServiceLoader` 都用**线程上下文类加载器**（TCCL）去加载实现。这就是"父加载器请求子加载器加载"的逆向委派，等于在委派链上开了一个口子。

代价是隐式的全局状态：TCCL 设错了，`ServiceLoader` 就找不到实现；线程池里复用的线程带着上一个任务的 TCCL，还会造成类加载器泄漏。

## 破坏二：应用服务器

Tomcat 要让一个 JVM 里跑多个 Web 应用，并且每个应用用自己的库版本。

![Tomcat 的加载器结构](/imgs/jvm/classloader-again/1606314615671.png)

它的做法是给每个应用一个 `WebappClassLoader`，默认**先自己找**（`WEB-INF/classes`、`WEB-INF/lib`），找不到再委派给父加载器。这样两个应用各自带一份 `spring-core` 也不会冲突，因为它们的类被不同的加载器加载，互相不可见。

但对 `java.*` 和容器自己的类，委派顺序仍然保留——否则应用就能顶替 `Object`。

这一类"子优先"的委派，本质上是用隔离换掉了唯一性：同名类在不同应用里可以共存，代价是跨应用传对象时必须经过序列化，不能直接强转。

### 热替换的实现

![热替换](/imgs/jvm/classloader-again/v2-f462bdd3dc5a7a042f015a001418ace7_720w.jpg)

热替换的原理很朴素：**丢弃旧加载器，新建一个加载器重新加载**。

一个类在同一个加载器里不能重新定义，但换一个加载器就可以。所以做法是：把需要热替换的类放到独立的加载器下，检测到类文件变化时，丢弃整个加载器（连同它加载的所有类），新建一个加载器重新加载。旧的 `Class` 对象和实例随加载器一起变成垃圾。

第 12 篇会用代码把这件事跑一遍，并用 `-Xlog:class+unload` 验证旧类真的被卸载了。

## 破坏三：OSGi 的网状委派

OSGi 把委派从"树"变成了"网"。每个 bundle 有自己的加载器，通过 `Import-Package` 和 `Export-Package` 声明依赖，加载时按声明去找提供方，而不是按父子关系。

好处是可以同时存在同一个包的两个版本；代价是依赖关系图复杂，启动顺序、循环依赖、包版本冲突都变成需要专门治理的问题。这也是 OSGi 在业务系统里没能普及的原因之一。

## 破坏四：模块层

JDK 9 的模块系统没有推翻委派，而是在委派前加了一步：**先判断这个类属于哪个模块，如果能定位到模块，就交给负责该模块的加载器**。

![Java 9 模块与加载器](/imgs/jvm/classloader-again/v2-7330dc8512c9601fe5763b3a4670eb19_720w.jpg)

![模块层结构](/imgs/jvm/classloader-again/v2-50a4ca1f2b9c138f254b74019a2707ca_720w.jpg)

这解释了为什么 App 加载器加载一个应用类时，会先"想一想这个类是不是某个系统模块里的"。模块层（`ModuleLayer`）还允许同一组模块被加载多次，形成互相隔离的层——这是 JDK 9 之后做插件化、脚本引擎隔离的正规做法。

## 沙箱安全机制：从 JDK 1.0 到今天

老讲义里的"沙箱"经历了四个阶段。

**JDK 1.0**：所有本地代码信任，远程代码放在沙箱里运行，只能访问有限资源。

![JDK 1.0 沙箱](/imgs/jvm/classloader-again/v2-7abe41db64d0581fbd4a12a6740d5e8b_720w.jpg)

**JDK 1.1**：引入" trusted code"概念，本地代码和签名过的远程代码可以访问系统资源。

![JDK 1.1 沙箱](/imgs/jvm/classloader-again/v2-426438333fac31d93a557b96a54e6ef7_720w.jpg)

**JDK 1.2**：引入策略文件与 `ProtectionDomain`，权限按"代码来源 + 签名者"授予，沙箱从"全有或全无"变成细粒度。

![JDK 1.2 沙箱](/imgs/jvm/classloader-again/v2-caa86d101bcefac2ff3c999f785aea3b_720w.jpg)

**JDK 1.6**：引入域组合与权限的动态授予，`AccessController.doPrivileged` 成为标准写法。

![JDK 1.6 沙箱](/imgs/jvm/classloader-again/v2-adaa39b4ef655f867765b68ec8cb3498_720w.jpg)

这条线在今天就断了：**JDK 17 废弃安全管理器，JDK 24 起永久禁用（JEP 486）**，`System.setSecurityManager` 直接抛异常。

今天的"沙箱"实际是三样东西：**模块封装**（`--add-opens` 之外不能反射进 JDK 内部）、**类加载器隔离**（不同加载器加载的类互相不可见）、**进程/容器级隔离**。

所以如果有人拿"沙箱机制阻止你替换 String"来论证安全性，可以补一句：真正拦住的那一层是包名检查，不是安全管理器；而安全管理器本身，在 JDK 25 上已经不能用了。

## 这一篇的结论

- 类加载器带来命名空间、隔离与可控性，特征是可见性单向、单一性。
- 双亲委派就是 `loadClass` 里"查缓存 → 问父 → 自己找"的三段顺序，收益是唯一性与核心类不被顶替。
- 包名检查是第二道锁，`defineClass` 造 `java.lang.*` 会直接抛 `SecurityException`。
- SPI 用线程上下文类加载器做逆向委派，这是最常见的"破坏"，代价是隐式全局状态。
- Tomcat 用子优先换隔离，热替换靠丢弃加载器重建，OSGi 用网状换多版本共存，模块层用"先定模块再委派"。
- 安全管理器在 JDK 24 已永久禁用，今天的沙箱指模块封装、加载器隔离与容器隔离。
